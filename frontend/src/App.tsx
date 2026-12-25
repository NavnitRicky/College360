import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { lazy, Suspense, useEffect, type ReactNode } from 'react'
import { AuthProvider, useAuth } from './context/AuthContext'
import { Header } from './components/Header'
import { MemberTypeChooser } from './components/MemberTypeChooser'
import { Footer } from './components/Footer'
import { LoadingSkeleton } from './components/LoadingSkeleton'
import { HomePage } from './pages/Home'
import { ExplorePage } from './pages/Explore'
import { CollegeDetailPage } from './pages/CollegeDetail'
import { CoursesPage } from './pages/Courses'
import { CourseDetailPage } from './pages/CourseDetail'
import { ComparePage } from './pages/Compare'
import { ExamsPage } from './pages/Exams'
import { ExamDetailPage } from './pages/ExamDetail'
import { ScholarshipsPage } from './pages/Scholarships'
import { ScholarshipDetailPage } from './pages/ScholarshipDetail'
import { AboutPage } from './pages/About'
import { ContactPage } from './pages/Contact'
import { HelpPage } from './pages/Help'
import { PrivacyPage } from './pages/Privacy'
import { TermsPage } from './pages/Terms'
import { LoginPage } from './pages/Login'
import { RegisterPage } from './pages/Register'
import { DashboardPage } from './pages/Dashboard'
import { SavedPage } from './pages/Saved'
import { NetworkPage } from './pages/Network'
import { StudentProfilePage } from './pages/StudentProfile'
import { ConnectionsPage } from './pages/Connections'
import { MessagesPage } from './pages/Messages'
import { CommunityPage } from './pages/Community'
import { ProfileEditPage } from './pages/ProfileEdit'
import { MentorsPage } from './pages/Mentors'
import { MentorProfilePage } from './pages/MentorProfile'
import { MySessionsPage } from './pages/MySessions'
import { AvailabilityManagerPage } from './pages/AvailabilityManager'
import { SessionRoomPage } from './pages/SessionRoom'
import { AdmissionsPage } from './pages/Admissions'
import { ApplyPage } from './pages/ApplyPage'
import { MyApplicationsPage } from './pages/MyApplications'
import { ApplicationDetailPage } from './pages/ApplicationDetail'
import { CounsellingPage } from './pages/Counselling'
import { ScholarshipToolsPage } from './pages/ScholarshipTools'
import { CollegeAdminPage } from './pages/CollegeAdmin'
import { SuperAdminPage } from './pages/SuperAdmin'
import { AiAssistantPage } from './pages/AiAssistant'
import { NotFoundPage } from './pages/NotFound'

// Social-side pages (built by the second frontend worker) — lazy so the
// discovery bundle stays small. These files exist in src/pages/.
const EventsPage = lazy(() => import('./pages/Events').then((m) => ({ default: m.EventsPage })))
const EventDetailPage = lazy(() =>
  import('./pages/EventDetail').then((m) => ({ default: m.EventDetailPage })),
)
const RoommatesPage = lazy(() => import('./pages/Roommates').then((m) => ({ default: m.RoommatesPage })))
const NotificationsPage = lazy(() =>
  import('./pages/Notifications').then((m) => ({ default: m.NotificationsPage })),
)
const ForgotPasswordPage = lazy(() =>
  import('./pages/ForgotPassword').then((m) => ({ default: m.ForgotPasswordPage })),
)
const ResetPasswordPage = lazy(() =>
  import('./pages/ResetPassword').then((m) => ({ default: m.ResetPasswordPage })),
)
const VerifyEmailPage = lazy(() =>
  import('./pages/VerifyEmail').then((m) => ({ default: m.VerifyEmailPage })),
)
// Discovery admin (college form + bulk import) — lazy, admin-only weight.
const AdminCollegeFormPage = lazy(() =>
  import('./pages/AdminCollegeForm').then((m) => ({ default: m.AdminCollegeFormPage })),
)
const AdminBulkImportPage = lazy(() =>
  import('./pages/AdminBulkImport').then((m) => ({ default: m.AdminBulkImportPage })),
)
// Mandatory college approval workflow (owner submission/claim + admin review).
const SubmitCollegePage = lazy(() =>
  import('./pages/SubmitCollege').then((m) => ({ default: m.SubmitCollegePage })),
)
const ClaimCollegePage = lazy(() =>
  import('./pages/ClaimCollege').then((m) => ({ default: m.ClaimCollegePage })),
)
const MySubmissionsPage = lazy(() =>
  import('./pages/MySubmissions').then((m) => ({ default: m.MySubmissionsPage })),
)
const AdminReviewDetailPage = lazy(() =>
  import('./pages/AdminReviewDetail').then((m) => ({ default: m.AdminReviewDetailPage })),
)
// Verified Student Connect (Stage C) — lazy.
const StudentConnectPage = lazy(() =>
  import('./pages/StudentConnect').then((m) => ({ default: m.StudentConnectPage })),
)
const CollegeStudentConnectPage = lazy(() =>
  import('./pages/CollegeStudentConnect').then((m) => ({ default: m.CollegeStudentConnectPage })),
)
const StudentConnectApplyPage = lazy(() =>
  import('./pages/StudentConnectApply').then((m) => ({ default: m.StudentConnectApplyPage })),
)
const StudentConnectMentorPage = lazy(() =>
  import('./pages/StudentConnectMentor').then((m) => ({ default: m.StudentConnectMentorPage })),
)
const StudentConnectMyPage = lazy(() =>
  import('./pages/StudentConnectMy').then((m) => ({ default: m.StudentConnectMyPage })),
)

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
})

/** Redirects to /login when logged out (preserving the intended destination). */
function ProtectedRoute({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth()
  const location = useLocation()
  if (loading) {
    return (
      <div className="container-x py-16" aria-busy="true">
        <div className="h-6 w-48 animate-pulse rounded bg-slate-200" />
        <div className="mt-4 h-4 w-96 max-w-full animate-pulse rounded bg-slate-200" />
      </div>
    )
  }
  if (!user) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />
  }
  return <>{children}</>
}

/** SPA navigation keeps the old scroll position; every new page must open at the top. */
function ScrollToTop() {
  const { pathname, hash } = useLocation()
  useEffect(() => {
    if (!hash) window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior })
  }, [pathname, hash])
  return null
}

function Layout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col">
      <ScrollToTop />
      <MemberTypeChooser />
      <Header />
      <main className="w-full min-w-0 flex-1">{children}</main>
      <Footer />
    </div>
  )
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <BrowserRouter>
          <Layout>
            <Suspense
              fallback={
                <div className="container-x py-16" aria-busy="true">
                  <LoadingSkeleton lines={5} />
                </div>
              }
            >
            <Routes>
              <Route path="/" element={<HomePage />} />
              <Route path="/explore" element={<ExplorePage />} />
              <Route path="/colleges/:slug" element={<CollegeDetailPage />} />
              <Route path="/colleges/:slug/student-connect" element={<CollegeStudentConnectPage />} />
              <Route path="/student-connect" element={<StudentConnectPage />} />
              <Route
                path="/student-connect/apply"
                element={
                  <ProtectedRoute>
                    <StudentConnectApplyPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/student-connect/my"
                element={
                  <ProtectedRoute>
                    <StudentConnectMyPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/student-connect/consultations"
                element={
                  <ProtectedRoute>
                    <StudentConnectMyPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/student-connect/mentor"
                element={
                  <ProtectedRoute>
                    <StudentConnectMentorPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/student-connect/inbox"
                element={
                  <ProtectedRoute>
                    <StudentConnectMentorPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/student-connect/mentor/consultations"
                element={
                  <ProtectedRoute>
                    <StudentConnectMentorPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/student-connect/mentor/earnings"
                element={
                  <ProtectedRoute>
                    <StudentConnectMentorPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/student-connect/mentor/payouts"
                element={
                  <ProtectedRoute>
                    <StudentConnectMentorPage />
                  </ProtectedRoute>
                }
              />
              <Route path="/courses" element={<CoursesPage />} />
              <Route path="/courses/:id" element={<CourseDetailPage />} />
              <Route path="/compare" element={<ComparePage />} />
              <Route path="/exams" element={<ExamsPage />} />
              <Route path="/exams/:slug" element={<ExamDetailPage />} />
              <Route path="/scholarships" element={<ScholarshipsPage />} />
              <Route path="/scholarships/:id" element={<ScholarshipDetailPage />} />
              <Route path="/events" element={<EventsPage />} />
              <Route path="/events/:id" element={<EventDetailPage />} />
              <Route path="/forgot-password" element={<ForgotPasswordPage />} />
              <Route path="/reset-password" element={<ResetPasswordPage />} />
              <Route path="/verify-email" element={<VerifyEmailPage />} />
              <Route path="/about" element={<AboutPage />} />
              <Route path="/contact" element={<ContactPage />} />
              <Route path="/help" element={<HelpPage />} />
              <Route path="/privacy" element={<PrivacyPage />} />
              <Route path="/terms" element={<TermsPage />} />
              <Route path="/login" element={<LoginPage />} />
              <Route path="/register" element={<RegisterPage />} />
              <Route path="/network" element={<NetworkPage />} />
              <Route path="/network/:userId" element={<StudentProfilePage />} />
              <Route path="/community" element={<CommunityPage />} />
              <Route path="/mentors" element={<MentorsPage />} />
              <Route path="/mentors/:userId" element={<MentorProfilePage />} />
              <Route path="/admissions" element={<AdmissionsPage />} />
              <Route path="/scholarships/tools" element={<ScholarshipToolsPage />} />
              <Route
                path="/sessions"
                element={
                  <ProtectedRoute>
                    <MySessionsPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/sessions/:id/room"
                element={
                  <ProtectedRoute>
                    <SessionRoomPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/mentor/availability"
                element={
                  <ProtectedRoute>
                    <AvailabilityManagerPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/applications"
                element={
                  <ProtectedRoute>
                    <MyApplicationsPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/applications/new"
                element={
                  <ProtectedRoute>
                    <ApplyPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/applications/:id"
                element={
                  <ProtectedRoute>
                    <ApplicationDetailPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/counselling"
                element={
                  <ProtectedRoute>
                    <CounsellingPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/college-admin/:collegeId"
                element={
                  <ProtectedRoute>
                    <CollegeAdminPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/admin"
                element={
                  <ProtectedRoute>
                    <SuperAdminPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/admin/colleges/new"
                element={
                  <ProtectedRoute>
                    <AdminCollegeFormPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/admin/colleges/:id/edit"
                element={
                  <ProtectedRoute>
                    <AdminCollegeFormPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/submit-college"
                element={
                  <ProtectedRoute>
                    <SubmitCollegePage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/claim-college"
                element={
                  <ProtectedRoute>
                    <ClaimCollegePage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/my-submissions"
                element={
                  <ProtectedRoute>
                    <MySubmissionsPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/admin/review/:collegeId"
                element={
                  <ProtectedRoute>
                    <AdminReviewDetailPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/admin/import"
                element={
                  <ProtectedRoute>
                    <AdminBulkImportPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/ai"
                element={
                  <ProtectedRoute>
                    <AiAssistantPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/connections"
                element={
                  <ProtectedRoute>
                    <ConnectionsPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/messages"
                element={
                  <ProtectedRoute>
                    <MessagesPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/messages/:conversationId"
                element={
                  <ProtectedRoute>
                    <MessagesPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/profile/edit"
                element={
                  <ProtectedRoute>
                    <ProfileEditPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/roommates"
                element={
                  <ProtectedRoute>
                    <RoommatesPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/notifications"
                element={
                  <ProtectedRoute>
                    <NotificationsPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/dashboard"
                element={
                  <ProtectedRoute>
                    <DashboardPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/saved"
                element={
                  <ProtectedRoute>
                    <SavedPage />
                  </ProtectedRoute>
                }
              />
              <Route path="*" element={<NotFoundPage />} />
            </Routes>
            </Suspense>
          </Layout>
        </BrowserRouter>
      </AuthProvider>
    </QueryClientProvider>
  )
}
