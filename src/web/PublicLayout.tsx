import React, { useState, useEffect } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ChevronDown, Menu, X, ArrowRight, CheckCircle2 } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { OPPORTUNITY_CATEGORIES, type OpportunityRecord } from '../shared/types.ts';
import { useAuth, getDefaultDashboardPath } from '../context/AuthContext.tsx';
import { apiFetch, getDeadlineInfo, getOpportunityPath } from '../lib/api.ts';
import { useToast } from '../context/ToastContext.tsx';

export function PublicLayout({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const { showToast } = useToast();
  const location = useLocation();
  const navigate = useNavigate();

  const [scrolled, setScrolled] = useState(false);
  const [megaOpen, setMegaOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [newsletterEmail, setNewsletterEmail] = useState('');
  const [newsletterSubscribed, setNewsletterSubscribed] = useState(false);
  const [submittingNews, setSubmittingNews] = useState(false);

  const { data: deadlineData, isError: deadlineLoadFailed } = useQuery({
    queryKey: ['public-deadline-ribbon'],
    queryFn: () =>
      apiFetch<{ items: OpportunityRecord[]; total: number }>(
      '/opportunities?deadlineWindow=90d&limit=50&sort=deadline'
      ),
    staleTime: 5 * 60 * 1000
  });

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    setMegaOpen(false);
    setMobileOpen(false);
  }, [location.pathname, location.search]);

  const handleNewsletterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newsletterEmail.trim()) return;
    setSubmittingNews(true);
    try {
      await apiFetch('/newsletter/subscribe', {
        method: 'POST',
        body: JSON.stringify({ email: newsletterEmail.trim(), country: 'Global' })
      });
      setNewsletterSubscribed(true);
      setNewsletterEmail('');
      showToast('Subscribed to weekly verified opportunity digests.', 'success');
    } catch (err) {
      showToast((err as Error).message, 'error');
    } finally {
      setSubmittingNews(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-white text-[#0F172A] font-sans selection:bg-slate-200">
      {/* Top Navbar matching Worker Vibes theme */}
      <header
        className={`sticky top-0 z-40 bg-white/95 backdrop-blur-md border-b border-slate-100 transition-all duration-200 ${
          scrolled ? 'shadow-[0_4px_20px_-10px_rgba(15,23,42,0.06)]' : ''
        }`}
      >
        <div className="max-w-7xl mx-auto flex items-center justify-between gap-6 px-6 h-20">
          {/* Brand Logo matching [W] Worker Vibes in screenshot */}
          <Link to="/" className="flex items-center gap-3 shrink-0">
            <div className="w-10 h-10 rounded-xl bg-[#1E293B] text-white flex items-center justify-center font-bold text-xl shadow-xs tracking-tight">
              W
            </div>
            <div className="flex flex-col">
              <span className="font-extrabold text-xl sm:text-2xl tracking-tight text-[#0F172A]">
                Worker <span className="text-[#EA580C]">Vibes</span>
              </span>
            </div>
          </Link>

          {/* Navigation Links: Home, Jobs, Categories, Companies, About, Contact */}
          <nav
            aria-label="Primary Navigation"
            className="hidden lg:flex items-center gap-5 text-sm font-medium text-slate-600"
          >
            <Link
              to="/"
              className={`hover:text-[#0F172A] transition-colors ${
                location.pathname === '/' ? 'text-[#0F172A] font-bold' : ''
              }`}
            >
              Home
            </Link>
            <Link
              to="/jobs"
              className={`hover:text-[#0F172A] transition-colors ${
                location.pathname.startsWith('/jobs') ? 'text-[#0F172A] font-bold' : ''
              }`}
            >
              Jobs
            </Link>
            <Link
              to="/paid-projects"
              className={`hover:text-[#0F172A] transition-colors ${
                location.pathname.startsWith('/paid-projects') ? 'text-[#0F172A] font-bold' : ''
              }`}
            >
              Paid Projects
            </Link>

            {/* Categories dropdown toggle */}
            <button
              type="button"
              onClick={() => setMegaOpen((prev) => !prev)}
              aria-expanded={megaOpen}
              className="inline-flex items-center gap-1 hover:text-[#0F172A] transition-colors cursor-pointer"
            >
              <span>Categories</span>
              <ChevronDown
                className={`w-4 h-4 transition-transform duration-150 ${
                  megaOpen ? 'rotate-180 text-[#EA580C]' : ''
                }`}
              />
            </button>

            <Link
              to="/companies"
              className={`hover:text-[#0F172A] transition-colors ${
                location.pathname.startsWith('/companies') ? 'text-[#0F172A] font-bold' : ''
              }`}
            >
              Companies
            </Link>
            <Link
              to="/about"
              className={`hover:text-[#0F172A] transition-colors ${
                location.pathname === '/about' ? 'text-[#0F172A] font-bold' : ''
              }`}
            >
              About
            </Link>
            <Link
              to="/contact"
              className={`hover:text-[#0F172A] transition-colors ${
                location.pathname === '/contact' ? 'text-[#0F172A] font-bold' : ''
              }`}
            >
              Contact
            </Link>
          </nav>

          {/* Right Action Buttons matching screenshot: Browse Jobs (outline pill) & Post a Job (solid navy pill) */}
          <div className="flex items-center gap-3 shrink-0">
            <Link
              to="/opportunities"
              className="hidden sm:inline-flex items-center justify-center px-6 py-2.5 text-sm font-semibold text-[#0F172A] bg-white border border-[#0F172A] hover:bg-slate-50 rounded-full transition-all duration-150"
            >
              Browse Jobs
            </Link>

            <button
              type="button"
              onClick={() => {
                if (user) {
                  navigate(getDefaultDashboardPath(user));
                } else {
                  navigate('/auth?mode=register');
                }
              }}
              className="inline-flex items-center justify-center px-6 py-2.5 text-sm font-semibold text-white bg-[#1E293B] hover:bg-[#0F172A] rounded-full transition-all duration-150 shadow-xs"
            >
              {user ? (user.role === 'COMPANY' ? 'Post a Job' : 'Dashboard') : 'Post a Job'}
            </button>

            <button
              type="button"
              onClick={() => setMobileOpen((prev) => !prev)}
              aria-label="Toggle navigation menu"
              className="lg:hidden p-2 rounded-xl text-[#0F172A] hover:bg-slate-100"
            >
              {mobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </div>

        {/* Categories Mega-Menu Modal */}
        {megaOpen && (
          <div className="hidden lg:block border-t border-slate-100 bg-white/98 shadow-xl">
            <div className="max-w-7xl mx-auto px-6 py-8">
              <div className="flex items-center justify-between mb-5 pb-3 border-b border-slate-100">
                <div>
                  <p className="text-base font-bold text-[#0F172A]">
                    Explore Opportunity Categories
                  </p>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Jobs, fully funded scholarships, internships, fellowships &amp; free certifications
                  </p>
                </div>
                <div className="flex items-center gap-5 text-xs font-semibold">
                  <Link
                    to="/opportunities"
                    className="inline-flex items-center gap-1 text-[#EA580C] hover:underline"
                  >
                    <span>View All Listings</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </Link>
                </div>
              </div>

              <div className="grid grid-cols-4 gap-4">
                {OPPORTUNITY_CATEGORIES.filter((c) => c.slug !== 'all').map((cat) => (
                  <Link
                    key={cat.slug}
                    to={`/categories/${cat.slug}`}
                    className="p-3.5 rounded-2xl hover:bg-slate-50 transition-colors border border-transparent hover:border-slate-200"
                  >
                    <p className="text-sm font-bold text-[#0F172A] hover:text-indigo-600 transition-colors">
                      {cat.label}
                    </p>
                    <p className="text-xs text-slate-500 line-clamp-2 mt-1 leading-relaxed">
                      {cat.description}
                    </p>
                  </Link>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Mobile Navigation Drawer */}
        {mobileOpen && (
          <div className="lg:hidden border-t border-slate-100 bg-white px-6 py-5 space-y-4 max-h-[82vh] overflow-y-auto">
            <div className="grid grid-cols-2 gap-2">
              <Link
                to="/"
                className="py-2.5 px-3 text-sm font-medium rounded-xl bg-slate-50 text-[#0F172A]"
              >
                Home
              </Link>
              <Link
                to="/jobs"
                className="py-2.5 px-3 text-sm font-medium rounded-xl bg-slate-50 text-[#0F172A]"
              >
                Jobs
              </Link>
              <Link
                to="/paid-projects"
                className="py-2.5 px-3 text-sm font-semibold rounded-xl bg-teal-50 text-teal-900"
              >
                Paid Projects
              </Link>
              <Link
                to="/scholarships"
                className="py-2.5 px-3 text-sm font-medium rounded-xl bg-slate-50 text-[#0F172A]"
              >
                Scholarships
              </Link>
              <Link
                to="/internships"
                className="py-2.5 px-3 text-sm font-medium rounded-xl bg-slate-50 text-[#0F172A]"
              >
                Internships
              </Link>
              <Link
                to="/certifications"
                className="py-2.5 px-3 text-sm font-medium rounded-xl bg-slate-50 text-[#0F172A]"
              >
                Certifications
              </Link>
              <Link
                to="/companies"
                className="py-2.5 px-3 text-sm font-medium rounded-xl bg-slate-50 text-[#0F172A]"
              >
                Companies
              </Link>
            </div>

            <div className="pt-3 border-t border-slate-100 flex flex-col gap-2.5">
              <Link
                to="/opportunities"
                className="w-full py-2.5 px-4 text-center text-sm font-semibold text-[#0F172A] border border-slate-900 rounded-full"
              >
                Browse Jobs
              </Link>
              <button
                type="button"
                onClick={() => navigate(user ? getDefaultDashboardPath(user) : '/auth?mode=register')}
                className="w-full py-2.5 px-4 text-center text-sm font-semibold text-white bg-[#1E293B] rounded-full"
              >
                {user ? 'My Workspace' : 'Post a Job'}
              </button>
            </div>
          </div>
        )}
      </header>

      {deadlineData?.items.length ? (
        <section className="deadline-ribbon" aria-label="Upcoming application deadlines">
          <div className="deadline-ribbon-label">
            <span className="deadline-live-dot" />
            <span>Upcoming deadlines</span>
          </div>
          <div className="deadline-ticker-viewport">
            <div className="deadline-ticker-track">
              {[0, 1].map((copy) => (
                <div
                  key={copy}
                  className="deadline-ticker-group"
                  aria-hidden={copy === 1 ? true : undefined}
                >
                  {deadlineData.items.slice(0, 8).map((opportunity) => {
                    const deadline = getDeadlineInfo(opportunity.deadline, opportunity.status);
                    return copy === 0 ? (
                      <Link
                        key={opportunity.id}
                        to={getOpportunityPath(opportunity.type, opportunity.slug)}
                        className="deadline-ticker-item"
                      >
                        <span className="deadline-ticker-title">{opportunity.title}</span>
                        <span className="deadline-ticker-days">{deadline.label}</span>
                        <ArrowRight className="h-3.5 w-3.5" />
                      </Link>
                    ) : (
                      <span key={opportunity.id} className="deadline-ticker-item">
                        <span className="deadline-ticker-title">{opportunity.title}</span>
                        <span className="deadline-ticker-days">{deadline.label}</span>
                        <ArrowRight className="h-3.5 w-3.5" />
                      </span>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
          <Link to="/opportunities?deadlineWindow=90d" className="deadline-ribbon-link">
            All deadlines <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </section>
      ) : deadlineLoadFailed ? (
        <div className="deadline-ribbon-error" role="status">
          Deadline updates are temporarily unavailable.{' '}
          <Link to="/opportunities">Browse opportunities</Link>
        </div>
      ) : null}

      {/* Main Content */}
      <main className="flex-1">{children}</main>

      {/* Clean Airy Footer matching theme */}
      <footer className="bg-slate-50/80 border-t border-slate-200 mt-20">
        <div className="max-w-7xl mx-auto px-6 py-16">
          {/* Newsletter Section */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 pb-12 border-b border-slate-200 items-center">
            <div className="lg:col-span-7">
              <h2 className="text-xl font-bold text-[#0F172A]">
                Stay updated with the latest opportunities
              </h2>
              <p className="text-sm text-slate-500 mt-1 max-w-xl">
                Get new jobs, remote roles, and fully funded scholarships sent directly to your inbox every week.
              </p>
            </div>
            <div className="lg:col-span-5">
              {newsletterSubscribed ? (
                <div className="flex items-center gap-2 text-sm text-emerald-700 font-medium bg-emerald-50 border border-emerald-200 rounded-full px-5 py-3">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>You're subscribed! Check your inbox for upcoming alerts.</span>
                </div>
              ) : (
                <form onSubmit={handleNewsletterSubmit} className="flex flex-col sm:flex-row gap-2.5">
                  <input
                    type="email"
                    required
                    value={newsletterEmail}
                    onChange={(e) => setNewsletterEmail(e.target.value)}
                    placeholder="Enter your email"
                    aria-label="Email address for job alerts"
                    className="flex-1 bg-white border border-slate-200 rounded-full px-5 py-3 text-sm text-[#0F172A] placeholder:text-slate-400 focus:outline-none focus:border-slate-800"
                  />
                  <button
                    type="submit"
                    disabled={submittingNews}
                    className="px-6 py-3 bg-[#1E293B] hover:bg-[#0F172A] text-white text-sm font-semibold rounded-full transition-colors whitespace-nowrap shrink-0"
                  >
                    {submittingNews ? 'Subscribing...' : 'Subscribe'}
                  </button>
                </form>
              )}
            </div>
          </div>

          {/* Directory Links */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-8 py-12 text-sm">
            <div>
              <p className="font-bold text-[#0F172A] mb-3">Job Seekers</p>
              <ul className="space-y-2.5 text-slate-500">
                <li><Link to="/jobs" className="hover:text-[#0F172A]">Browse All Jobs</Link></li>
                <li><Link to="/categories/remote-jobs" className="hover:text-[#0F172A]">Remote Positions</Link></li>
                <li><Link to="/categories/international-jobs" className="hover:text-[#0F172A]">International Careers</Link></li>
                <li><Link to="/companies" className="hover:text-[#0F172A]">Company Profiles</Link></li>
              </ul>
            </div>

            <div>
              <p className="font-bold text-[#0F172A] mb-3">Education &amp; Grants</p>
              <ul className="space-y-2.5 text-slate-500">
                <li><Link to="/scholarships" className="hover:text-[#0F172A]">Fully Funded Scholarships</Link></li>
                <li><Link to="/internships" className="hover:text-[#0F172A]">Summer Internships</Link></li>
                <li><Link to="/certifications" className="hover:text-[#0F172A]">Free Certifications</Link></li>
                <li><Link to="/categories/fellowships" className="hover:text-[#0F172A]">Global Fellowships</Link></li>
              </ul>
            </div>

            <div>
              <p className="font-bold text-[#0F172A] mb-3">Employers &amp; Institutions</p>
              <ul className="space-y-2.5 text-slate-500">
                <li><Link to="/auth?mode=register" className="hover:text-[#0F172A]">Post a Job</Link></li>
                <li><Link to="/auth?mode=login" className="hover:text-[#0F172A]">Employer Login</Link></li>
                <li><Link to="/about" className="hover:text-[#0F172A]">Hiring Solutions</Link></li>
                <li><Link to="/contact" className="hover:text-[#0F172A]">Verification Support</Link></li>
              </ul>
            </div>

            <div>
              <p className="font-bold text-[#0F172A] mb-3">Worker Vibes</p>
              <ul className="space-y-2.5 text-slate-500">
                <li><Link to="/about" className="hover:text-[#0F172A]">About Us</Link></li>
                <li><Link to="/guides" className="hover:text-[#0F172A]">Career Guides</Link></li>
                <li><Link to="/contact" className="hover:text-[#0F172A]">Contact Editorial</Link></li>
                <li><Link to="/privacy" className="hover:text-[#0F172A]">Privacy Policy</Link></li>
              </ul>
            </div>
          </div>

          <div className="pt-8 border-t border-slate-200 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500">
            <p>© {new Date().getFullYear()} Worker Vibes. International Jobs, Scholarships &amp; Opportunities.</p>
            <div className="flex items-center gap-5">
              <Link to="/terms" className="hover:text-[#0F172A]">Terms</Link>
              <Link to="/privacy" className="hover:text-[#0F172A]">Privacy</Link>
              <Link to="/contact" className="hover:text-[#0F172A]">Support</Link>
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
