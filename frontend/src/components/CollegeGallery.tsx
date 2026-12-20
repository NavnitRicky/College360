// Campus gallery — real uploaded photos only. When the college has no
// photos, this shows an honest empty state; it never substitutes stock
// or placeholder imagery. 18 canonical categories + any extra category
// values the backend actually returns.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  CalendarDays, ChevronLeft, ChevronRight, Images, X, ZoomIn, ZoomOut,
} from 'lucide-react'
import { EmptyState } from './EmptyState'
import { formatDate, titleCase, type CollegeImage } from '../lib/apiCollegeProfile'

export const GALLERY_CATEGORIES = [
  'main_campus', 'college_building', 'academic_blocks', 'classroom',
  'computer_labs', 'science_labs', 'library', 'auditorium', 'hostel',
  'sports_ground', 'canteen', 'cafeteria', 'gym', 'swimming_pool',
  'seminar_hall', 'transportation', 'campus_events', 'student_activities',
] as const

function normalizeCategory(value?: string | null): string {
  return (value ?? '')
    .toLowerCase()
    .trim()
    .replace(/[\s-]+/g, '_')
}

function imageSrc(img: CollegeImage): string {
  return img.image_url ?? img.url ?? ''
}

export function CollegeGallery({
  images,
  collegeName,
}: {
  images: CollegeImage[]
  collegeName: string
}) {
  const [activeCategory, setActiveCategory] = useState<string>('all')
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null)
  const [zoom, setZoom] = useState(1)
  const touchStartX = useRef<number | null>(null)

  const categories = useMemo(() => {
    const present = new Set(images.map((i) => normalizeCategory(i.category)).filter(Boolean))
    const canonical = GALLERY_CATEGORIES.filter((c) => present.has(c))
    const extra = [...present].filter(
      (c) => !(GALLERY_CATEGORIES as readonly string[]).includes(c),
    )
    return [...canonical, ...extra]
  }, [images])

  const visible = useMemo(
    () =>
      activeCategory === 'all'
        ? images
        : images.filter((i) => normalizeCategory(i.category) === activeCategory),
    [images, activeCategory],
  )

  const close = useCallback(() => {
    setLightboxIndex(null)
    setZoom(1)
  }, [])
  const step = useCallback(
    (delta: number) => {
      setZoom(1)
      setLightboxIndex((idx) =>
        idx == null || visible.length === 0
          ? idx
          : (idx + delta + visible.length) % visible.length,
      )
    },
    [visible.length],
  )

  useEffect(() => {
    if (lightboxIndex == null) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
      else if (e.key === 'ArrowRight') step(1)
      else if (e.key === 'ArrowLeft') step(-1)
      else if (e.key === '+' || e.key === '=') setZoom((z) => Math.min(3, +(z + 0.25).toFixed(2)))
      else if (e.key === '-') setZoom((z) => Math.max(0.5, +(z - 0.25).toFixed(2)))
    }
    window.addEventListener('keydown', onKey)
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = ''
    }
  }, [lightboxIndex, close, step])

  if (images.length === 0) {
    return (
      <EmptyState
        icon={<Images className="h-6 w-6" aria-hidden />}
        title="No campus photos uploaded yet"
        description={`Photos of ${collegeName} will appear here once the college or verified students upload them. We do not show stock photos in place of the real campus.`}
      />
    )
  }

  const current = lightboxIndex != null ? visible[lightboxIndex] : null

  return (
    <div>
      {/* Category filter chips (18 canonical categories; only ones with
          real photos are shown, plus All) */}
      <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-2 sm:mx-0 sm:px-0" role="group" aria-label="Filter photos by category">
        {['all', ...categories].map((cat) => {
          const count =
            cat === 'all'
              ? images.length
              : images.filter((i) => normalizeCategory(i.category) === cat).length
          const active = activeCategory === cat
          return (
            <button
              key={cat}
              type="button"
              aria-pressed={active}
              onClick={() => setActiveCategory(cat)}
              className={`min-h-10 shrink-0 whitespace-nowrap rounded-full border px-3 py-1.5 text-sm font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                active
                  ? 'border-navy bg-navy text-white'
                  : 'border-slate-300 bg-white text-ink hover:border-navy hover:text-navy'
              }`}
            >
              {cat === 'all' ? 'All photos' : titleCase(cat)}
              <span className={`ml-1.5 text-xs ${active ? 'text-slate-300' : 'text-muted'}`}>{count}</span>
            </button>
          )
        })}
      </div>

      {visible.length === 0 ? (
        <EmptyState
          icon={<Images className="h-6 w-6" aria-hidden />}
          title="No photos in this category yet"
          description="Try another category, or view all photos."
        />
      ) : (
        <ul className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3 lg:grid-cols-4">
          {visible.map((img, i) => (
            <li key={img.id ?? `${imageSrc(img)}-${i}`}>
              <button
                type="button"
                onClick={() => {
                  setZoom(1)
                  setLightboxIndex(i)
                }}
                className="group block w-full overflow-hidden rounded-2xl border border-slate-200 bg-white text-left shadow-sm transition hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                aria-label={`View photo${img.caption ? `: ${img.caption}` : ''}`}
              >
                <img
                  src={imageSrc(img)}
                  alt={img.caption ?? `${collegeName} ${titleCase(img.category) || 'campus'} photo`}
                  loading="lazy"
                  className="aspect-[4/3] w-full object-cover transition duration-300 group-hover:scale-[1.03]"
                />
                <span className="block px-2.5 py-2 sm:px-3">
                  <span className="block truncate text-sm font-medium text-ink">
                    {img.caption ?? titleCase(img.category) ?? 'Campus photo'}
                  </span>
                  <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted">
                    {img.category && <span>{titleCase(img.category)}</span>}
                    {(img.uploaded_at || img.created_at) && (
                      <span className="flex items-center gap-1">
                        <CalendarDays className="h-3 w-3" aria-hidden />
                        {formatDate(img.uploaded_at ?? img.created_at)}
                      </span>
                    )}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {/* Fullscreen lightbox */}
      {current && lightboxIndex != null && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`${collegeName} photo viewer`}
          className="fixed inset-0 z-50 flex flex-col bg-navy/95 backdrop-blur-sm"
          onTouchStart={(e) => {
            touchStartX.current = e.touches[0]?.clientX ?? null
          }}
          onTouchEnd={(e) => {
            const start = touchStartX.current
            const end = e.changedTouches[0]?.clientX
            touchStartX.current = null
            if (start == null || end == null) return
            if (end - start < -48) step(1)
            else if (end - start > 48) step(-1)
          }}
        >
          <div className="flex items-center justify-between gap-2 px-4 py-3 text-white">
            <p className="min-w-0 break-words text-sm font-medium">
              {lightboxIndex + 1} / {visible.length}
              {current.category && <span className="ml-2 text-slate-300">{titleCase(current.category)}</span>}
            </p>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                aria-label="Zoom out"
                onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.25).toFixed(2)))}
                className="inline-flex min-h-10 min-w-10 items-center justify-center rounded-lg p-2 transition hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                <ZoomOut className="h-5 w-5" aria-hidden />
              </button>
              <span className="w-10 text-center text-xs text-slate-300 sm:w-12">{Math.round(zoom * 100)}%</span>
              <button
                type="button"
                aria-label="Zoom in"
                onClick={() => setZoom((z) => Math.min(3, +(z + 0.25).toFixed(2)))}
                className="inline-flex min-h-10 min-w-10 items-center justify-center rounded-lg p-2 transition hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                <ZoomIn className="h-5 w-5" aria-hidden />
              </button>
              <button
                type="button"
                aria-label="Close photo viewer"
                onClick={close}
                className="inline-flex min-h-10 min-w-10 items-center justify-center rounded-lg p-2 transition hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                <X className="h-5 w-5" aria-hidden />
              </button>
            </div>
          </div>

          <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto px-2 pb-4 sm:px-12">
            <button
              type="button"
              aria-label="Previous photo"
              onClick={() => step(-1)}
              className="absolute left-2 top-1/2 z-10 inline-flex min-h-11 min-w-11 -translate-y-1/2 items-center justify-center rounded-full bg-white/20 p-2 sm:bg-white/10 text-white transition hover:bg-white/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              <ChevronLeft className="h-6 w-6" aria-hidden />
            </button>
            <img
              src={imageSrc(current)}
              alt={current.caption ?? `${collegeName} campus photo`}
              onDoubleClick={() => setZoom((z) => (z > 1 ? 1 : 2))}
              className="max-h-full max-w-full rounded-xl object-contain transition-transform duration-200"
              style={{ transform: `scale(${zoom})` }}
            />
            <button
              type="button"
              aria-label="Next photo"
              onClick={() => step(1)}
              className="absolute right-2 top-1/2 z-10 inline-flex min-h-11 min-w-11 -translate-y-1/2 items-center justify-center rounded-full bg-white/20 p-2 sm:bg-white/10 text-white transition hover:bg-white/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              <ChevronRight className="h-6 w-6" aria-hidden />
            </button>
          </div>

          <div className="px-4 pb-5 text-center text-white">
            {current.caption && <p className="break-words font-medium">{current.caption}</p>}
            {(current.uploaded_at || current.created_at) && (
              <p className="mt-1 flex items-center justify-center gap-1 text-xs text-slate-300">
                <CalendarDays className="h-3.5 w-3.5" aria-hidden />
                Uploaded {formatDate(current.uploaded_at ?? current.created_at)}
              </p>
            )}
            <p className="mt-2 hidden text-xs text-slate-400 sm:block">
              Use ← → to browse, + / − to zoom, Esc to close. Double-click to toggle zoom.
            </p>
          </div>
        </div>
      )}
    </div>
  )
}
