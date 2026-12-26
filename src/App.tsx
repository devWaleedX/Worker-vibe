import React, { Suspense, lazy, useEffect } from 'react';
import { BrowserRouter, Routes, Route, useLocation, Navigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from './context/AuthContext.tsx';
import { ToastProvider } from './context/ToastContext.tsx';
import { PublicLayout } from './web/PublicLayout.tsx';
import { HomePage } from './web/HomePage.tsx';
import { OpportunityDirectoryPage } from './web/OpportunityDirectoryPage.tsx';
import { OpportunityDetailPage } from './web/OpportunityDetailPage.tsx';
const PaidProjectsDirectoryPage = lazy(() =>
  import('./web/PaidProjectsPage.tsx').then((m) => ({
    default: m.PaidProjectsDirectoryPage
  }))
);
const PaidProjectDetailPage = lazy(() =>
  import('./web/PaidProjectsPage.tsx').then((m) => ({
    default: m.PaidProjectDetailPage
  }))
);
const SearchResultsPage = lazy(() =>
  import('./web/SearchResultsPage.tsx').then((m) => ({
    default: m.SearchResultsPage
  }))
);
import {
  CompaniesDirectoryPage,
  CompanyProfilePage,
  GuidesDirectoryPage,
  GuideDetailPage,
  AboutPage,
  ContactPage,
  LegalPage
} from './web/PublicPages.tsx';
import { AuthPage } from './auth/AuthPage.tsx';
import { VerifyEmailPage } from './auth/VerifyEmailPage.tsx';
import { VerifyPhonePage } from './auth/VerifyPhonePage.tsx';
import { RegistrationFeePage } from './auth/RegistrationFeePage.tsx';
import { IdentityVerificationPage } from './auth/IdentityVerificationPage.tsx';
import { ProfessionalOnboardingPage } from './auth/ProfessionalOnboardingPage.tsx';

// Code-split Authenticated Dashboard Bundles for Fast Initial Paint
const ApplicantOverviewPage = lazy(() =>
  import('./dashboard/ApplicantDashboard.tsx').then((m) => ({
    default: m.ApplicantOverviewPage
  }))
);
const ApplicantProfilePage = lazy(() =>
  import('./dashboard/ApplicantDashboard.tsx').then((m) => ({
    default: m.ApplicantProfilePage
  }))
);
const ApplicantCvBuilderPage = lazy(() =>
  import('./dashboard/ApplicantDashboard.tsx').then((m) => ({
    default: m.ApplicantCvBuilderPage
  }))
);
const ApplicantRecommendationsPage = lazy(() =>
  import('./dashboard/ApplicantDashboard.tsx').then((m) => ({
    default: m.ApplicantRecommendationsPage
  }))
);
const ApplicantSavedPage = lazy(() =>
  import('./dashboard/ApplicantDashboard.tsx').then((m) => ({
    default: m.ApplicantSavedPage
  }))
);
const ApplicantApplicationsPage = lazy(() =>
  import('./dashboard/ApplicantDashboard.tsx').then((m) => ({
    default: m.ApplicantApplicationsPage
  }))
);
const ApplicantNotificationsPage = lazy(() =>
  import('./dashboard/ApplicantDashboard.tsx').then((m) => ({
    default: m.ApplicantNotificationsPage
  }))
);

const CompanyOverviewPage = lazy(() =>
  import('./dashboard/CompanyDashboard.tsx').then((m) => ({
    default: m.CompanyOverviewPage
  }))
);
const CompanyJobsPage = lazy(() =>
  import('./dashboard/CompanyDashboard.tsx').then((m) => ({
    default: m.CompanyJobsPage
  }))
);
const CompanyApplicationsPage = lazy(() =>
  import('./dashboard/CompanyDashboard.tsx').then((m) => ({
    default: m.CompanyApplicationsPage
  }))
);
const CompanyProjectsPage = lazy(() =>
  import('./dashboard/CompanyProjectsPage.tsx').then((m) => ({
    default: m.CompanyProjectsPage
  }))
);

const AdminOverviewPage = lazy(() =>
  import('./dashboard/AdminDashboard.tsx').then((m) => ({
    default: m.AdminOverviewPage
  }))
);
const AdminOpportunitiesPage = lazy(() =>
  import('./dashboard/AdminDashboard.tsx').then((m) => ({
    default: m.AdminOpportunitiesPage
  }))
);
const AdminCompaniesPage = lazy(() =>
  import('./dashboard/AdminDashboard.tsx').then((m) => ({
    default: m.AdminCompaniesPage
  }))
);
const AdminUsersPage = lazy(() =>
  import('./dashboard/AdminDashboard.tsx').then((m) => ({
    default: m.AdminUsersPage
  }))
);
const AdminAnalyticsPage = lazy(() =>
  import('./dashboard/AdminDashboard.tsx').then((m) => ({
    default: m.AdminAnalyticsPage
  }))
);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 45_000,
      refetchOnWindowFocus: false,
      retry: 1
    }
  }
});

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

function PublicWrap({ children }: { children: React.ReactNode }) {
  return <PublicLayout>{children}</PublicLayout>;
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <AuthProvider>
          <BrowserRouter>
            <ScrollToTop />
            <Suspense
              fallback={
                <div className="min-h-screen bg-white flex items-center justify-center text-xs font-medium text-[#64748B]">
                  Loading Global Opportunity Hub...
                </div>
              }
            >
              <Routes>
                {/* Application A: Public SEO Website Routes */}
                <Route
                  path="/"
                  element={
                    <PublicWrap>
                      <HomePage />
                    </PublicWrap>
                  }
                />
                <Route
                  path="/opportunities"
                  element={
                    <PublicWrap>
                      <OpportunityDirectoryPage presetCategory="all" />
                    </PublicWrap>
                  }
                />
                <Route
                  path="/search"
                  element={
                    <PublicWrap>
                      <SearchResultsPage />
                    </PublicWrap>
                  }
                />
                <Route
                  path="/jobs"
                  element={
                    <PublicWrap>
                      <OpportunityDirectoryPage presetCategory="jobs-group" />
                    </PublicWrap>
                  }
                />
                <Route
                  path="/jobs/:slug"
                  element={
                    <PublicWrap>
                      <OpportunityDetailPage />
                    </PublicWrap>
                  }
                />
                <Route
                  path="/paid-projects"
                  element={
                    <PublicWrap>
                      <PaidProjectsDirectoryPage />
                    </PublicWrap>
                  }
                />
                <Route
                  path="/paid-projects/:slug"
                  element={
                    <PublicWrap>
                      <PaidProjectDetailPage />
                    </PublicWrap>
                  }
                />
                <Route
                  path="/scholarships"
                  element={
                    <PublicWrap>
                      <OpportunityDirectoryPage presetCategory="scholarships-group" />
                    </PublicWrap>
                  }
                />
                <Route
                  path="/scholarships/:slug"
                  element={
                    <PublicWrap>
                      <OpportunityDetailPage />
                    </PublicWrap>
                  }
                />
                <Route
                  path="/internships"
                  element={
                    <PublicWrap>
                      <OpportunityDirectoryPage presetCategory="internships" />
                    </PublicWrap>
                  }
                />
                <Route
                  path="/internships/:slug"
                  element={
                    <PublicWrap>
                      <OpportunityDetailPage />
                    </PublicWrap>
                  }
                />
                <Route
                  path="/certifications"
                  element={
                    <PublicWrap>
                      <OpportunityDirectoryPage presetCategory="certifications-group" />
                    </PublicWrap>
                  }
                />
                <Route
                  path="/certifications/:slug"
                  element={
                    <PublicWrap>
                      <OpportunityDetailPage />
                    </PublicWrap>
                  }
                />
                <Route
                  path="/categories/:categorySlug"
                  element={
                    <PublicWrap>
                      <OpportunityDirectoryPage />
                    </PublicWrap>
                  }
                />
                <Route
                  path="/companies"
                  element={
                    <PublicWrap>
                      <CompaniesDirectoryPage />
                    </PublicWrap>
                  }
                />
                <Route
                  path="/companies/:slug"
                  element={
                    <PublicWrap>
                      <CompanyProfilePage />
                    </PublicWrap>
                  }
                />
                <Route
                  path="/guides"
                  element={
                    <PublicWrap>
                      <GuidesDirectoryPage />
                    </PublicWrap>
                  }
                />
                <Route
                  path="/blog"
                  element={<Navigate to="/guides" replace />}
                />
                <Route
                  path="/guides/:slug"
                  element={
                    <PublicWrap>
                      <GuideDetailPage />
                    </PublicWrap>
                  }
                />
                <Route
                  path="/about"
                  element={
                    <PublicWrap>
                      <AboutPage />
                    </PublicWrap>
                  }
                />
                <Route
                  path="/contact"
                  element={
                    <PublicWrap>
                      <ContactPage />
                    </PublicWrap>
                  }
                />
                <Route
                  path="/privacy"
                  element={
                    <PublicWrap>
                      <LegalPage type="privacy" />
                    </PublicWrap>
                  }
                />
                <Route
                  path="/terms"
                  element={
                    <PublicWrap>
                      <LegalPage type="terms" />
                    </PublicWrap>
                  }
                />

                {/* Authentication */}
                <Route path="/auth" element={<AuthPage />} />
                <Route path="/verify-email" element={<VerifyEmailPage />} />
                <Route path="/verify-phone" element={<VerifyPhonePage />} />
                <Route path="/registration-fee" element={<RegistrationFeePage />} />
                <Route path="/identity-verification" element={<IdentityVerificationPage />} />
                <Route path="/onboarding" element={<ProfessionalOnboardingPage />} />

                {/* Application B: Authenticated Applicant, Company & Admin Dashboards */}
                <Route path="/dashboard" element={<ApplicantOverviewPage />} />
                <Route path="/dashboard/profile" element={<ApplicantProfilePage />} />
                <Route path="/dashboard/cv" element={<ApplicantCvBuilderPage />} />
                <Route path="/dashboard/recommendations" element={<ApplicantRecommendationsPage />} />
                <Route path="/dashboard/saved" element={<ApplicantSavedPage />} />
                <Route path="/dashboard/applications" element={<ApplicantApplicationsPage />} />
                <Route path="/dashboard/notifications" element={<ApplicantNotificationsPage />} />

                <Route path="/company/dashboard" element={<CompanyOverviewPage />} />
                <Route path="/company/jobs" element={<CompanyJobsPage />} />
                <Route path="/company/projects" element={<CompanyProjectsPage />} />
                <Route path="/company/applications" element={<CompanyApplicationsPage />} />

                <Route path="/admin/dashboard" element={<AdminOverviewPage />} />
                <Route path="/admin/opportunities" element={<AdminOpportunitiesPage />} />
                <Route path="/admin/companies" element={<AdminCompaniesPage />} />
                <Route path="/admin/users" element={<AdminUsersPage />} />
                <Route path="/admin/analytics" element={<AdminAnalyticsPage />} />

                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </Suspense>
          </BrowserRouter>
        </AuthProvider>
      </ToastProvider>
    </QueryClientProvider>
  );
}
