import React, { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  LayoutDashboard,
  UserCircle,
  FileText,
  Compass,
  Bookmark,
  Send,
  Bell,
  Building2,
  Briefcase,
  Users,
  HandCoins,
  ShieldCheck,
  BarChart3,
  LogOut,
  Menu,
  X,
  ArrowUpRight
} from 'lucide-react';
import {
  isWorkerDemoOnboardingPending,
  isWorkerIdentityVerificationPending,
  isWorkerOnboardingDeadlineExpired,
  isWorkerPhoneVerificationPending,
  isWorkerProfessionalOnboardingPending,
  isWorkerRegistrationFeePending,
  useAuth
} from '../context/AuthContext.tsx';
import { apiFetch } from '../lib/api.ts';
import type { NotificationRecord, UserRole } from '../shared/types.ts';

interface DashboardLayoutProps {
  allowedRoles: UserRole[];
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}

export function DashboardLayout({
  allowedRoles,
  title,
  subtitle,
  children
}: DashboardLayoutProps) {
  const { user, isLoading, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);

  const isFeeRestricted =
    isWorkerPhoneVerificationPending(user) ||
    isWorkerRegistrationFeePending(user) ||
    isWorkerDemoOnboardingPending(user) ||
    isWorkerIdentityVerificationPending(user) ||
    isWorkerProfessionalOnboardingPending(user) ||
    isWorkerOnboardingDeadlineExpired(user);

  const { data: notifData } = useQuery({
    queryKey: ['user-notifications', user?.id],
    queryFn: () => apiFetch<{ notifications: NotificationRecord[] }>('/notifications'),
    enabled: Boolean(user && !isFeeRestricted)
  });

  if (isLoading) {
    return (
      <div className="min-h-screen bg-[#F5F7FA] flex items-center justify-center">
        <div className="text-sm font-medium text-[#64748B]">Loading workspace...</div>
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/auth?mode=login" replace />;
  }

  if (user.role === 'USER' && !user.emailVerified && !user.isLegacyAccount) {
    return <Navigate to="/verify-email" replace />;
  }

  if (isWorkerPhoneVerificationPending(user)) {
    return <Navigate to="/verify-phone" replace />;
  }

  if (isWorkerRegistrationFeePending(user)) {
    return <Navigate to="/registration-fee" replace />;
  }

  if (isWorkerOnboardingDeadlineExpired(user)) {
    return (
      <Navigate
        to={user.identityVerificationStatus === 'APPROVED' ? '/onboarding' : '/identity-verification'}
        replace
      />
    );
  }

  if (isWorkerIdentityVerificationPending(user)) {
    if (user.identityVerificationStatus === 'PENDING_REVIEW') {
      const handlePendingLogout = async () => {
        await logout();
        navigate('/auth?mode=login', { replace: true });
      };
      return (
        <main className="min-h-screen bg-[#F5F7FA] flex items-center justify-center px-4 py-10">
          <div className="w-full max-w-lg rounded-2xl border border-[#E5E7EB] bg-white p-8 shadow-sm">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-sky-50 text-sky-700 mb-5">
              <ShieldCheck className="h-6 w-6" />
            </div>
            <p className="text-xs font-semibold text-sky-800 mb-1.5">
              Identity Verification · Pending Review
            </p>
            <h1 className="font-display text-2xl font-extrabold tracking-tight text-[#111827]">
              Dashboard Access Restricted
            </h1>
            <p className="mt-2.5 text-sm leading-6 text-[#475569]">
              Your identity verification submission is currently pending review. Your Worker
              dashboard, applications, proposals, and notifications remain restricted until your
              identity is approved and Professional Onboarding is completed.
            </p>
            <div className="mt-6 flex flex-col gap-3 sm:flex-row">
              <Link
                to="/identity-verification"
                className="inline-flex min-h-[44px] flex-1 items-center justify-center rounded-xl bg-slate-950 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-800 whitespace-nowrap"
              >
                View Verification Status
              </Link>
              <button
                type="button"
                onClick={handlePendingLogout}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-slate-200 px-5 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 whitespace-nowrap"
              >
                Sign Out
              </button>
            </div>
          </div>
        </main>
      );
    }
    return <Navigate to="/identity-verification" replace />;
  }

  if (isWorkerProfessionalOnboardingPending(user)) {
    return <Navigate to="/onboarding" replace />;
  }

  if (isWorkerDemoOnboardingPending(user)) {
    const handleRestrictedLogout = async () => {
      await logout();
      navigate('/auth?mode=login', { replace: true });
    };
    return (
      <main className="min-h-screen bg-[#F5F7FA] flex items-center justify-center px-4 py-10">
        <div className="w-full max-w-lg rounded-2xl border border-[#E5E7EB] bg-white p-8 shadow-sm">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-amber-50 text-amber-700 mb-5">
            <ShieldCheck className="h-6 w-6" />
          </div>
          <p className="text-xs font-semibold text-amber-800 mb-1.5">
            Onboarding Pending · Demo Mode
          </p>
          <h1 className="font-display text-2xl font-extrabold tracking-tight text-[#111827]">
            Dashboard Access Restricted
          </h1>
          <p className="mt-2.5 text-sm leading-6 text-[#475569]">
            Demo registration fee step completed. No real payment was made.
          </p>
          <p className="mt-3 rounded-xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-xs leading-5 text-amber-950">
            Your Worker dashboard, applications, proposals, and notifications remain restricted
            until Identity Verification and Professional Onboarding are implemented and completed.
          </p>
          <div className="mt-6 flex flex-col gap-3 sm:flex-row">
            {user.devIdentityTestingAllowed === true ? (
              <Link
                to="/identity-verification"
                className="inline-flex min-h-[44px] flex-1 items-center justify-center rounded-xl bg-slate-950 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-800 whitespace-nowrap"
              >
                Continue to Identity Verification
              </Link>
            ) : (
              <Link
                to="/"
                className="inline-flex min-h-[44px] flex-1 items-center justify-center rounded-xl bg-slate-950 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-800"
              >
                Return to Website
              </Link>
            )}
            <button
              type="button"
              onClick={handleRestrictedLogout}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-[#E5E7EB] bg-white px-5 py-2.5 text-sm font-semibold text-[#334155] transition hover:bg-slate-50"
            >
              <LogOut className="h-4 w-4" />
              Sign Out
            </button>
          </div>
        </div>
      </main>
    );
  }

  if (!allowedRoles.includes(user.role)) {
    return (
      <div className="min-h-screen bg-[#F5F7FA] flex items-center justify-center p-6">
        <div className="bg-white border border-[#E5E7EB] rounded-2xl p-8 max-w-md text-center">
          <h1 className="text-lg font-bold text-[#111827] mb-2">Role Access Restricted</h1>
          <p className="text-xs text-[#64748B] mb-5">
            Your current session ({user.role}) does not have permission to view this workspace.
          </p>
          <Link
            to="/"
            className="px-4 py-2 bg-[#4F46E5] text-white text-xs font-semibold rounded-lg"
          >
            Return Home
          </Link>
        </div>
      </div>
    );
  }

  const unreadCount = (notifData?.notifications || []).filter((n) => !n.isRead).length;

  const handleMarkAllRead = async () => {
    await apiFetch('/notifications/read-all', { method: 'POST' });
    queryClient.invalidateQueries({ queryKey: ['user-notifications'] });
  };

  const applicantNav = [
    { to: '/dashboard', label: 'Overview', icon: LayoutDashboard },
    { to: '/dashboard/profile', label: 'Profile & Settings', icon: UserCircle },
    { to: '/dashboard/cv', label: 'Digital CV Builder', icon: FileText },
    { to: '/dashboard/recommendations', label: 'Smart Matches', icon: Compass },
    { to: '/dashboard/saved', label: 'Saved Shortlist', icon: Bookmark },
    { to: '/dashboard/applications', label: 'Applications', icon: Send },
    { to: '/dashboard/notifications', label: 'Notifications', icon: Bell }
  ];

  const companyNav = [
    { to: '/company/dashboard', label: 'Organization Overview', icon: Building2 },
    { to: '/company/jobs', label: 'Manage Listings', icon: Briefcase },
    { to: '/company/projects', label: 'Paid Projects', icon: HandCoins },
    { to: '/company/applications', label: 'Candidate ATS', icon: Users }
  ];

  const adminNav = [
    { to: '/admin/dashboard', label: 'Governance Overview', icon: ShieldCheck },
    { to: '/admin/opportunities', label: 'Moderate Listings', icon: Briefcase },
    { to: '/admin/companies', label: 'Verify Employers', icon: Building2 },
    { to: '/admin/users', label: 'Users & Reports', icon: Users },
    { to: '/admin/analytics', label: 'Audit & Analytics', icon: BarChart3 }
  ];

  const navItems =
    user.role === 'COMPANY'
      ? companyNav
      : user.role === 'ADMIN' || user.role === 'SUPER_ADMIN'
      ? adminNav
      : applicantNav;

  const handleLogout = async () => {
    await logout();
    navigate('/');
  };

  const sidebarContent = (
    <div className="h-full flex flex-col justify-between bg-white border-r border-[#E5E7EB] w-64">
      <div>
        <div className="h-16 px-6 flex items-center justify-between border-b border-[#E5E7EB]">
          <Link
            to="/"
            className="font-display text-sm font-bold text-[#111827] whitespace-nowrap"
          >
            Global Opportunity Hub
          </Link>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            className="lg:hidden p-1 text-[#64748B]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-4 py-5 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = location.pathname === item.to;
            return (
              <Link
                key={item.to}
                to={item.to}
                onClick={() => setSidebarOpen(false)}
                className={`flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-xs font-semibold transition-colors ${
                  active
                    ? 'bg-indigo-50 text-[#4F46E5]'
                    : 'text-[#64748B] hover:text-[#111827] hover:bg-[#F8FAFC]'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="whitespace-nowrap">{item.label}</span>
              </Link>
            );
          })}
        </div>
      </div>

      <div className="p-4 border-t border-[#E5E7EB] space-y-3">
        <Link
          to="/opportunities"
          className="flex items-center justify-between px-3.5 py-2 rounded-lg bg-[#F8FAFC] text-xs font-semibold text-[#111827] hover:bg-indigo-50/60"
        >
          <span>Public Directory</span>
          <ArrowUpRight className="w-3.5 h-3.5 text-[#4F46E5]" />
        </Link>

        <div className="px-2">
          <p className="text-xs font-bold text-[#111827] truncate">{user.fullName}</p>
          <p className="text-[11px] text-[#64748B] truncate">
            {user.email} · {user.role}
          </p>
        </div>

        <button
          type="button"
          onClick={handleLogout}
          className="w-full flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold text-[#DC2626] hover:bg-red-50 transition-colors"
        >
          <LogOut className="w-4 h-4" />
          <span>Sign Out</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#F5F7FA] text-[#111827] flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block shrink-0 sticky top-0 h-screen">{sidebarContent}</aside>

      {/* Mobile Sidebar Drawer */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-50 bg-black/40 flex lg:hidden">
          {sidebarContent}
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Workspace Top Bar Contract */}
        <header className="h-16 bg-white border-b border-[#E5E7EB] px-6 flex items-center justify-between gap-4 sticky top-0 z-30">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              aria-label="Open workspace navigation"
              className="lg:hidden p-2 rounded-lg hover:bg-[#F8FAFC]"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="min-w-0">
              <h1 className="text-base font-bold text-[#111827] truncate">{title}</h1>
              {subtitle && (
                <p className="text-xs text-[#64748B] truncate hidden sm:block">{subtitle}</p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0 relative">
            <button
              type="button"
              onClick={() => setNotifOpen((prev) => !prev)}
              aria-label="Notifications"
              className="relative p-2 rounded-lg border border-[#E5E7EB] bg-white hover:bg-[#F8FAFC] text-[#111827]"
            >
              <Bell className="w-4 h-4" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 px-1.5 py-0.2 bg-[#4F46E5] text-white text-[10px] font-mono tabular-nums font-bold rounded-md">
                  {unreadCount}
                </span>
              )}
            </button>

            {notifOpen && (
              <div className="absolute right-0 top-12 w-80 sm:w-96 bg-white border border-[#E5E7EB] rounded-2xl shadow-xl p-4 z-40">
                <div className="flex items-center justify-between pb-3 border-b border-[#E5E7EB]">
                  <span className="text-xs font-bold text-[#111827]">Notifications</span>
                  <button
                    type="button"
                    onClick={handleMarkAllRead}
                    className="text-[11px] font-semibold text-[#4F46E5] hover:underline"
                  >
                    Mark all read
                  </button>
                </div>
                <div className="divide-y divide-[#E5E7EB] max-h-72 overflow-y-auto">
                  {(notifData?.notifications || []).length === 0 ? (
                    <p className="text-xs text-[#64748B] py-6 text-center">
                      No notifications yet.
                    </p>
                  ) : (
                    (notifData?.notifications || []).map((n) => (
                      <div
                        key={n.id}
                        className={`py-3 ${n.isRead ? 'opacity-70' : 'bg-indigo-50/30 px-2 rounded-lg my-1'}`}
                      >
                        <p className="text-xs font-semibold text-[#111827]">{n.title}</p>
                        <p className="text-[11px] text-[#64748B] mt-0.5 leading-snug">
                          {n.message}
                        </p>
                        {n.actionUrl && (
                          <Link
                            to={n.actionUrl}
                            onClick={() => setNotifOpen(false)}
                            className="inline-block text-[11px] font-semibold text-[#4F46E5] mt-1"
                          >
                            Open →
                          </Link>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        </header>

        <main className="flex-1 p-6 lg:p-8 max-w-[1280px] w-full mx-auto">{children}</main>
      </div>
    </div>
  );
}
