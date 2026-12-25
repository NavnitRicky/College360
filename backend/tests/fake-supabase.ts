/**
 * In-memory fake of the supabase-js client surface the routes use.
 *
 * Why this exists: the Phase 2 routes need a database AND a verified
 * JWT to exercise anything past auth (duplicate-connection 409s, blocked
 * messaging 403s, like idempotency, review duplicates, ...), and the VM
 * has no real Supabase project. This fake implements the PostgREST
 * query-builder chain the routes actually call — select / insert /
 * update / delete / upsert, eq / neq / in / ilike / gte / lte / is /
 * not / or, order / range / limit, single / maybeSingle, count: exact
 * with head — plus auth.getUser, backed by plain in-memory tables.
 *
 * It is test-only: tests install it with setSupabaseClientForTests().
 * It deliberately does NOT implement embeds (routes do joins in memory
 * with separate queries), RLS, or PostgREST's full filter language.
 * Unique constraints the routes rely on for 409s are enforced
 * (connection pairs, likes, bookmarks, helpful votes, one pending
 * verification per user, one profile per user).
 *
 * Auth: a token of the form `fake-token-<userId>` verifies as that user;
 * anything else is an invalid token. Test user ids are fixed UUIDs (see
 * tests/networking*.test.ts).
 */
import { randomUUID } from 'node:crypto';

export type Row = Record<string, unknown>;

type Predicate = (row: Row) => boolean;

/** Unique keys per table; null means "no constraint for this row". */
const UNIQUE_KEYS: Record<string, Array<(row: Row) => string | null>> = {
  student_profiles: [(r) => `user:${String(r.user_id)}`],
  alumni_profiles: [(r) => `user:${String(r.user_id)}`],
  student_connections: [
    (r) => {
      const [a, b] = [String(r.requester_id), String(r.addressee_id)].sort();
      return `pair:${a}|${b}`;
    },
  ],
  likes: [(r) => `like:${String(r.post_id)}|${String(r.user_id)}`],
  post_bookmarks: [(r) => `bm:${String(r.post_id)}|${String(r.user_id)}`],
  review_helpful_votes: [(r) => `hv:${String(r.review_id)}|${String(r.user_id)}`],
  conversation_participants: [(r) => `cp:${String(r.conversation_id)}|${String(r.user_id)}`],
  saved_colleges: [(r) => `sc:${String(r.user_id)}|${String(r.college_id)}`],
  student_follows: [(r) => `follow:${String(r.follower_id)}|${String(r.following_id)}`],
  // LinkedIn networking (026)
  skill_endorsements: [
    (r) => `endorse:${String(r.profile_user_id)}|${String(r.endorser_id)}|${String(r.skill).toLowerCase()}`,
  ],
  user_blocks: [(r) => `block:${String(r.blocker_id)}|${String(r.blocked_id)}`],
  event_registrations: [(r) => `er:${String(r.event_id)}|${String(r.user_id)}`],
  student_verifications: [(r) => (r.status === 'pending' ? `pending:${String(r.user_id)}` : null)],
  // Verified Student Connect (017): one mentor per user, unique weekly
  // slots, singleton settings, one pricing row per combo, one open
  // free-connect request per requester per college.
  student_connect_mentors: [(r) => `sc-mentor:${String(r.user_id)}`],
  student_connect_availability: [
    (r) => `sc-slot:${String(r.mentor_id)}|${String(r.day_of_week)}|${String(r.start_time)}`,
  ],
  student_connect_settings: [(r) => `sc-settings:${String(r.id)}`],
  student_connect_pricing: [
    (r) =>
      `sc-pricing:${String(r.college_id ?? '')}|${String(r.category ?? '')}|${String(r.duration_model)}`,
  ],
  student_connect_requests: [
    (r) => (r.status === 'pending' ? `sc-open:${String(r.requester_id)}|${String(r.college_id)}` : null),
  ],
  // Verified Student Connect premium (018): unique booking code,
  // per-user idempotency key, one earning + one review per consultation.
  student_connect_consultations: [
    (r) => `sc-booking:${String(r.booking_code)}`,
    (r) => (r.idempotency_key ? `sc-idem:${String(r.user_id)}|${String(r.idempotency_key)}` : null),
  ],
  student_connect_earnings: [(r) => `sc-earning:${String(r.consultation_id)}`],
  student_connect_reviews: [(r) => `sc-review:${String(r.consultation_id)}`],
  payments: [
    (r) => (r.razorpay_order_id ? `pay-order:${String(r.razorpay_order_id)}` : null),
    (r) => (r.razorpay_payment_id ? `pay-id:${String(r.razorpay_payment_id)}` : null),
  ],
};

function ilikeMatch(value: unknown, pattern: string): boolean {
  if (typeof value !== 'string') return false;
  const starts = pattern.startsWith('%');
  const ends = pattern.endsWith('%');
  const needle = pattern.replace(/^%/, '').replace(/%$/, '').toLowerCase();
  const hay = value.toLowerCase();
  if (starts && ends) return hay.includes(needle);
  if (starts) return hay.endsWith(needle);
  if (ends) return hay.startsWith(needle);
  return hay === needle;
}

function parseOrSegment(segment: string): Predicate {
  const firstDot = segment.indexOf('.');
  const secondDot = segment.indexOf('.', firstDot + 1);
  const col = segment.slice(0, firstDot);
  const op = segment.slice(firstDot + 1, secondDot === -1 ? undefined : secondDot);
  const raw = secondDot === -1 ? '' : segment.slice(secondDot + 1);
  return (row: Row): boolean => {
    const v = row[col];
    switch (op) {
      case 'ilike':
        return ilikeMatch(v, raw);
      case 'eq':
        return String(v) === raw;
      case 'neq':
        return String(v) !== raw;
      case 'is':
        return raw === 'null' ? v === null || v === undefined : String(v) === raw;
      default:
        return false;
    }
  };
}

function compareValues(a: unknown, b: unknown, ascending: boolean, nullsFirst?: boolean): number {
  const aNull = a === null || a === undefined;
  const bNull = b === null || b === undefined;
  if (aNull && bNull) return 0;
  if (aNull) return nullsFirst ? -1 : 1;
  if (bNull) return nullsFirst ? 1 : -1;
  if ((a as number | string) < (b as number | string)) return ascending ? -1 : 1;
  if ((a as number | string) > (b as number | string)) return ascending ? 1 : -1;
  return 0;
}

interface QueryResult {
  data: unknown;
  error: { code?: string; message: string } | null;
  count?: number | null;
}

class FakeQuery {
  private op: 'select' | 'insert' | 'update' | 'delete' | 'upsert' = 'select';
  private filters: Predicate[] = [];
  private orders: Array<{ col: string; ascending: boolean; nullsFirst?: boolean }> = [];
  private rangeFrom?: number;
  private rangeTo?: number;
  private limitN?: number;
  private columns?: string;
  private countOpt?: string;
  private head = false;
  private singleMode: 'single' | 'maybeSingle' | null = null;
  private writeRows: Row[] = [];
  private updateValues: Row = {};
  private upsertConflict?: string;
  private hasSelectAfterWrite = false;
  private returnColumns?: string;

  constructor(
    private fake: FakeSupabase,
    private table: string,
  ) {}

  select(columns?: string, options?: { count?: string; head?: boolean }): this {
    if (this.op === 'select') {
      this.columns = columns;
      if (options?.count) this.countOpt = options.count;
      if (options?.head) this.head = true;
    } else {
      this.hasSelectAfterWrite = true;
      this.returnColumns = columns;
    }
    return this;
  }

  insert(rows: Row | Row[]): this {
    this.op = 'insert';
    this.writeRows = Array.isArray(rows) ? rows : [rows];
    return this;
  }

  update(values: Row): this {
    this.op = 'update';
    this.updateValues = values;
    return this;
  }

  delete(): this {
    this.op = 'delete';
    return this;
  }

  upsert(rows: Row | Row[], options?: { onConflict?: string }): this {
    this.op = 'upsert';
    this.writeRows = Array.isArray(rows) ? rows : [rows];
    this.upsertConflict = options?.onConflict;
    return this;
  }

  eq(col: string, value: unknown): this {
    this.filters.push((r) => r[col] === value);
    return this;
  }

  neq(col: string, value: unknown): this {
    this.filters.push((r) => r[col] !== value);
    return this;
  }

  gt(col: string, value: number): this {
    this.filters.push((r) => typeof r[col] === 'number' && (r[col] as number) > value);
    return this;
  }

  gte(col: string, value: number): this {
    this.filters.push((r) => typeof r[col] === 'number' && (r[col] as number) >= value);
    return this;
  }

  lt(col: string, value: number): this {
    this.filters.push((r) => typeof r[col] === 'number' && (r[col] as number) < value);
    return this;
  }

  lte(col: string, value: number): this {
    this.filters.push((r) => typeof r[col] === 'number' && (r[col] as number) <= value);
    return this;
  }

  in(col: string, values: unknown[]): this {
    this.filters.push((r) => values.includes(r[col]));
    return this;
  }

  ilike(col: string, pattern: string): this {
    this.filters.push((r) => ilikeMatch(r[col], pattern));
    return this;
  }

  like(col: string, pattern: string): this {
    this.filters.push((r) => ilikeMatch(r[col], pattern));
    return this;
  }

  is(col: string, value: unknown): this {
    this.filters.push((r) => (value === null ? r[col] === null || r[col] === undefined : r[col] === value));
    return this;
  }

  not(col: string, op: string, value: unknown): this {
    if (op === 'is') {
      this.filters.push(
        (r) => !(value === null ? r[col] === null || r[col] === undefined : r[col] === value),
      );
    } else if (op === 'eq') {
      this.filters.push((r) => r[col] !== value);
    }
    return this;
  }

  or(filterString: string): this {
    const parts = filterString.split(',').map(parseOrSegment);
    this.filters.push((r) => parts.some((p) => p(r)));
    return this;
  }

  contains(_col: string, _values: unknown[]): this {
    // Not used by Phase 2 routes; present so Phase 1 chains don't crash.
    return this;
  }

  order(col: string, options?: { ascending?: boolean; nullsFirst?: boolean }): this {
    this.orders.push({ col, ascending: options?.ascending ?? true, nullsFirst: options?.nullsFirst });
    return this;
  }

  range(from: number, to: number): this {
    this.rangeFrom = from;
    this.rangeTo = to;
    return this;
  }

  limit(n: number): this {
    this.limitN = n;
    return this;
  }

  single(): this {
    this.singleMode = 'single';
    return this;
  }

  maybeSingle(): this {
    this.singleMode = 'maybeSingle';
    return this;
  }

  // Thenable: `await query` executes it.
  then<TResult1 = QueryResult, TResult2 = never>(
    onFulfilled?: ((value: QueryResult) => TResult1 | PromiseLike<TResult1>) | null,
    onRejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return this.execute().then(onFulfilled, onRejected);
  }

  catch<TResult = never>(
    onRejected?: ((reason: unknown) => TResult | PromiseLike<TResult>) | null,
  ): Promise<QueryResult | TResult> {
    return this.execute().catch(onRejected);
  }

  private project(row: Row, columns?: string): Row {
    const clean: Row = {};
    for (const [k, v] of Object.entries(row)) {
      if (!k.startsWith('_')) clean[k] = v;
    }
    if (!columns || columns.includes('*')) return clean;
    const out: Row = {};
    for (const part of columns.split(',')) {
      const col = part.trim();
      if (!col || col.includes('(')) continue;
      out[col] = col in clean ? clean[col] : null;
    }
    return out;
  }

  private finish(rows: Row[], columns?: string): QueryResult {
    const projected = rows.map((r) => this.project(r, columns));
    if (this.singleMode === 'single') {
      if (projected.length !== 1) {
        return {
          data: null,
          error: {
            code: 'PGRST116',
            message: projected.length === 0 ? 'No rows found' : 'Multiple rows found',
          },
        };
      }
      return { data: projected[0], error: null };
    }
    if (this.singleMode === 'maybeSingle') {
      if (projected.length > 1) {
        return { data: null, error: { code: 'PGRST116', message: 'Multiple rows found' } };
      }
      return { data: projected[0] ?? null, error: null };
    }
    return { data: projected, error: null };
  }

  private async execute(): Promise<QueryResult> {
    const store = this.fake.store[this.table] ?? (this.fake.store[this.table] = []);
    const matches = (row: Row): boolean => this.filters.every((f) => f(row));

    if (this.op === 'select') {
      let rows = store.filter(matches);
      const count = this.countOpt === 'exact' ? rows.length : null;
      rows = [...rows].sort((a, b) => {
        for (const o of this.orders) {
          const c = compareValues(a[o.col], b[o.col], o.ascending, o.nullsFirst);
          if (c !== 0) return c;
        }
        // Deterministic tiebreak: insertion order, in the direction of
        // the first ordering (newest first when ordering created_at desc).
        const dir = this.orders.length > 0 && !this.orders[0].ascending ? -1 : 1;
        return ((a._seq as number) - (b._seq as number)) * dir;
      });
      if (this.head) return { data: [], error: null, count };
      if (this.rangeFrom !== undefined) rows = rows.slice(this.rangeFrom, (this.rangeTo ?? this.rangeFrom) + 1);
      else if (this.limitN !== undefined) rows = rows.slice(0, this.limitN);
      return { ...this.finish(rows, this.columns), count };
    }

    if (this.op === 'insert') {
      const inserted: Row[] = [];
      for (const partial of this.writeRows) {
        const row = this.fake.newRow(partial);
        const violation = this.fake.checkUnique(this.table, row, store);
        if (violation) {
          return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
        }
        store.push(row);
        inserted.push(row);
      }
      if (!this.hasSelectAfterWrite) return { data: null, error: null };
      return this.finish(inserted, this.returnColumns);
    }

    if (this.op === 'upsert') {
      const affected: Row[] = [];
      for (const partial of this.writeRows) {
        const conflictCol = this.upsertConflict;
        const existing =
          conflictCol !== undefined
            ? store.find((r) => r[conflictCol] === partial[conflictCol])
            : undefined;
        if (existing) {
          for (const [k, v] of Object.entries(partial)) {
            if (k !== 'id' && k !== 'created_at') existing[k] = v;
          }
          existing.updated_at = new Date().toISOString();
          affected.push(existing);
        } else {
          const row = this.fake.newRow(partial);
          const violation = this.fake.checkUnique(this.table, row, store);
          if (violation) {
            return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
          }
          store.push(row);
          affected.push(row);
        }
      }
      if (!this.hasSelectAfterWrite) return { data: null, error: null };
      return this.finish(affected, this.returnColumns);
    }

    if (this.op === 'update') {
      const matched = store.filter(matches);
      for (const row of matched) {
        Object.assign(row, this.updateValues);
        row.updated_at = new Date().toISOString();
      }
      if (!this.hasSelectAfterWrite) return { data: null, error: null };
      return this.finish(matched, this.returnColumns);
    }

    // delete
    const matched = store.filter(matches);
    for (const row of matched) {
      const idx = store.indexOf(row);
      if (idx !== -1) store.splice(idx, 1);
    }
    if (!this.hasSelectAfterWrite) return { data: null, error: null };
    return this.finish(matched, this.returnColumns);
  }
}

export class FakeSupabase {
  store: Record<string, Row[]> = {};
  /** Registration metadata per user id, surfaced via auth.getUser. */
  userMetadata: Record<string, Record<string, unknown>> = {};
  private seq = 0;

  auth = {
    getUser: async (token: string) => {
      const m = /^fake-token-(.+)$/.exec(token);
      if (!m) {
        return { data: { user: null }, error: { message: 'Invalid token' } };
      }
      const id = m[1];
      return { data: { user: { id, email: `${id}@example.com`, user_metadata: this.userMetadata[id] } }, error: null };
    },
  };

  from(table: string): FakeQuery {
    return new FakeQuery(this, table);
  }

  /** Fresh in-memory state (call between tests). */
  reset(): void {
    this.store = {};
    this.userMetadata = {};
    this.seq = 0;
  }

  /** Insert seed rows, filling id / timestamps when absent. */
  seed(table: string, rows: Row[]): Row[] {
    const store = this.store[table] ?? (this.store[table] = []);
    const out: Row[] = [];
    for (const partial of rows) {
      const row = this.newRow(partial);
      store.push(row);
      out.push(row);
    }
    return out;
  }

  newRow(partial: Row): Row {
    const now = new Date().toISOString();
    return {
      id: randomUUID(),
      created_at: now,
      updated_at: now,
      ...partial,
      _seq: ++this.seq,
    };
  }

  checkUnique(table: string, row: Row, store: Row[]): boolean {
    for (const keyFn of UNIQUE_KEYS[table] ?? []) {
      const key = keyFn(row);
      if (key === null) continue;
      for (const other of store) {
        const otherKey = keyFn(other);
        if (otherKey !== null && otherKey === key) return true;
      }
    }
    return false;
  }
}

export function createFakeSupabase(): FakeSupabase {
  return new FakeSupabase();
}
