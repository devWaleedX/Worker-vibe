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
import { isWorkerPhoneVerificationPending, useAuth } from '../context/AuthContext.tsx';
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

  const { data: notifData } = useQuery({
    queryKey: ['user-notifications', user?.id],
    queryFn: () => apiFetch<{ notifications: NotificationRecord[] }>('/notifications'),
    enabled: Boolean(user && !isWorkerPhoneVerificationPending(user))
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
