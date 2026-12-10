import { Link, useSearchParams } from 'react-router-dom';
import PreviousPrivacy from './legal/PrivacyMay2026';

const EFFECTIVE_DATE = 'December 10, 2026';
const CONTACT_EMAIL = 'hello@superlocalseo.com';

export default function Privacy() {
  const [params] = useSearchParams();
  if (params.get('version') === '2026-05-07') return <PreviousPrivacy />;
  return (
    <div className="min-h-screen bg-white text-slate-900">
      {/* Nav */}
      <header className="border-b border-slate-100 px-6 py-4">
        <div className="max-w-4xl mx-auto flex items-center justify-between">
          <Link to="/" className="font-bold text-lg text-slate-900 hover:text-brand-500 transition-colors">
            SuperLocalSEO
          </Link>
          <Link to="/login" className="text-sm text-slate-600 hover:text-slate-900">
            Sign in
          </Link>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-6 py-16">
        <h1 className="text-4xl font-bold text-slate-900 mb-2">Privacy Policy</h1>
        <p className="text-sm text-slate-500 mb-12">Effective {EFFECTIVE_DATE}</p>

        <p className="mb-8 rounded-lg bg-slate-50 p-4 text-sm text-slate-600">This version applies to new accounts created on or after December 10, 2026 and explains our current data flows. Existing accounts retain the previous policy until any required change notice takes effect. This clarification does not authorize additional uses of their data. <Link className="underline" to="/privacy?version=2026-05-07">Previous Privacy Policy</Link></p>

        <div className="prose prose-slate max-w-none space-y-10">

          <section>
            <h2 className="text-xl font-semibold text-slate-900 mb-3">1. Overview</h2>
            <p className="text-slate-600 leading-relaxed">
              SuperLocalSEO ("we," "our," or "us") operates the SuperLocalSEO platform, a local SEO
              management service. This Privacy Policy explains what data we collect, how we use it,
              and your rights as a user. By using our platform you agree to the practices described here.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-slate-900 mb-3">2. Information We Collect</h2>
            <h3 className="text-base font-medium text-slate-800 mb-2">Account &amp; Billing Data</h3>
            <p className="text-slate-600 leading-relaxed mb-4">
              When you register we collect your name, email address, and password (stored as a bcrypt
              hash — never in plain text). If you subscribe to a paid plan, billing is handled by
              Stripe; we retain customer and subscription identifiers, invoice/payment status,
              selected plans and billing history needed to operate your account. Card details are
              entered through Stripe's payment interface.
            </p>
            <h3 className="text-base font-medium text-slate-800 mb-2">Business &amp; Location Data</h3>
            <p className="text-slate-600 leading-relaxed mb-4">
              To provide ranking, review, and citation services we collect the business name, address,
              phone number, website URL, and keywords you enter. This data is submitted to third-party
              SEO data and review management providers on your behalf to provide these services and generate reports.
            </p>
            <h3 className="text-base font-medium text-slate-800 mb-2">Third-Party OAuth Tokens</h3>
            <p className="text-slate-600 leading-relaxed mb-4">
              Google review connections use our review management provider, EmbedMyReviews, which
              handles the authorized provider connection. We retain provider organization/location
              identifiers and connection/import status. Google sign-in is separate. Where a direct
              integration is available and authorized, locally stored OAuth tokens are encrypted at rest.
              Direct Google profile management and direct Facebook integration are currently marked
              Coming soon in the app.
            </p>
            <h3 className="text-base font-medium text-slate-800 mb-2">Usage &amp; Log Data</h3>
            <p className="text-slate-600 leading-relaxed">
              We collect standard server logs (IP address, browser, pages visited, timestamps) for
              security monitoring and debugging. We do not sell or share log data with advertisers.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-slate-900 mb-3">Private Feedback and Support</h2>
            <p className="text-slate-600 leading-relaxed">Native private feedback is stored in SuperLocalSEO for the business receiving it, including the rating, message, optional name and contact details, and contact permission you provide. Feedback collected through EmbedMyReviews is processed by that provider. Private feedback is not automatically posted as a public review.</p>
            <p className="text-slate-600 leading-relaxed mt-4">The dashboard support widget sends your account email and business name to Crisp when it loads, even before you start a conversation. Support messages and browser/session context are processed by Crisp when you use the widget.</p>
          </section>
          <section>
            <h2 className="text-xl font-semibold text-slate-900 mb-3">3. How We Use Your Information</h2>
            <ul className="list-disc pl-5 space-y-2 text-slate-600 leading-relaxed">
              <li>Provide, operate, and improve the SuperLocalSEO platform</li>
              <li>Fetch ranking data, review data, and citation audits from our data partners on your behalf</li>
              <li>Generate automated monthly PDF reports and dashboard analytics</li>
              <li>Send transactional emails (billing receipts, password resets, review alerts)</li>
              <li>Detect and prevent fraud, abuse, or unauthorized access</li>
              <li>Comply with legal obligations</li>
            </ul>
            <p className="text-slate-600 leading-relaxed mt-4">
              We do not sell your personal data or business data to third parties. We do not use your
              data to train our own machine learning models. AI service requests support review
              drafting and business visibility checks. Those providers process requests under their
              own service terms and data policies.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-slate-900 mb-3">4. Third-Party Services</h2>
            <p className="text-slate-600 leading-relaxed mb-4">
              We share data with the following service providers only to the extent necessary to
              operate the platform:
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-sm border-collapse">
                <thead>
                  <tr className="border-b border-slate-200">
                    <th className="text-left py-2 pr-6 font-semibold text-slate-700">Provider</th>
                    <th className="text-left py-2 pr-6 font-semibold text-slate-700">Purpose</th>
                    <th className="text-left py-2 font-semibold text-slate-700">Data shared</th>
                  </tr>
                </thead>
                <tbody className="text-slate-600">
                  <tr className="border-b border-slate-100">
                    <td className="py-3 pr-6 font-medium">Stripe</td>
                    <td className="py-3 pr-6">Payment processing</td>
                    <td className="py-3">Name, email, billing address</td>
                  </tr>
                  <tr className="border-b border-slate-100">
                    <td className="py-3 pr-6 font-medium">BrightLocal</td>
                    <td className="py-3 pr-6">Rank tracking &amp; citation audits</td>
                    <td className="py-3">Business name, address, phone, keywords</td>
                  </tr>
                  <tr className="border-b border-slate-100">
                    <td className="py-3 pr-6 font-medium">EmbedMyReviews</td>
                    <td className="py-3 pr-6">Review imports, invitations, feedback &amp; widgets</td>
                    <td className="py-3">Business and location details, connected reviews, campaign contacts and feedback you submit or connect</td>
                  </tr>
                  <tr className="border-b border-slate-100">
                    <td className="py-3 pr-6 font-medium">Google</td>
                    <td className="py-3 pr-6">Optional sign-in and business lookup</td>
                    <td className="py-3">Sign-in authorization, business search and location details</td>
                  </tr>
                  <tr>
                    <td className="py-3 pr-6 font-medium">Anthropic; AI providers through DataForSEO</td>
                    <td className="py-3 pr-6">Review drafting and visibility checks for Claude, ChatGPT, Gemini and Perplexity</td>
                    <td className="py-3">Review text, reviewer name, rating and platform, plus business context for drafts; business names, categories, locations and search prompts for visibility checks</td>
                  </tr>
                  <tr className="border-b border-slate-100">
                    <td className="py-3 pr-6 font-medium">DataForSEO</td>
                    <td className="py-3 pr-6">Search results, business data, website audits and AI visibility</td>
                    <td className="py-3">Business identifiers, locations, keywords, website URLs and search prompts</td>
                  </tr>
                  <tr className="border-b border-slate-100">
                    <td className="py-3 pr-6 font-medium">Resend</td>
                    <td className="py-3 pr-6">Account emails and report delivery</td>
                    <td className="py-3">Recipient email, message content, report links or PDF attachments and delivery status</td>
                  </tr>
                  <tr>
                    <td className="py-3 pr-6 font-medium">Error monitoring</td>
                    <td className="py-3 pr-6">Diagnosing application failures</td>
                    <td className="py-3">Technical error, request and browser context when monitoring is enabled</td>
                  </tr>
                  <tr>
                    <td className="py-3 pr-6 font-medium">Crisp</td>
                    <td className="py-3 pr-6">Dashboard support chat</td>
                    <td className="py-3">Account email, business name, support messages and browser/session context</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-slate-900 mb-3">5. Data Retention</h2>
            <p className="text-slate-600 leading-relaxed">
              We retain your account data for as long as your account is active. If you cancel and
              request deletion, we delete your personal data within 30 days, except where retention
              is required by law (e.g., billing records for tax compliance, retained for 7 years).
              Ranking and review history data associated with your account is deleted along with your
              account on request.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-slate-900 mb-3">6. Security</h2>
            <p className="text-slate-600 leading-relaxed">
              All data is transmitted over TLS. Passwords are hashed with bcrypt. OAuth tokens are
              encrypted at rest with AES-256-GCM. We perform regular dependency audits and apply
              security patches promptly. No system is perfectly secure; please use a strong, unique
              password and contact us immediately if you suspect unauthorized access.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-slate-900 mb-3">7. Cookies</h2>
            <p className="text-slate-600 leading-relaxed">
              We use an HTTP-only, Secure refresh cookie to maintain your authenticated session,
              an access token in memory, and browser storage for preferences such as your selected
              plan and billing interval.
              We do not use tracking cookies, advertising cookies, or third-party analytics cookies.
              The Crisp live-chat widget (if enabled) may set its own cookies governed by Crisp's
              privacy policy.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-slate-900 mb-3">8. Your Rights</h2>
            <p className="text-slate-600 leading-relaxed mb-4">
              Depending on your location you may have the right to:
            </p>
            <ul className="list-disc pl-5 space-y-2 text-slate-600 leading-relaxed">
              <li>Access the personal data we hold about you</li>
              <li>Correct inaccurate data</li>
              <li>Request deletion of your data ("right to be forgotten")</li>
              <li>Export your data in a portable format</li>
              <li>Withdraw consent for data processing (this may affect your ability to use the platform)</li>
            </ul>
            <p className="text-slate-600 leading-relaxed mt-4">
              To exercise any of these rights, email us at{' '}
              <a href={`mailto:${CONTACT_EMAIL}`} className="text-brand-500 hover:underline">
                {CONTACT_EMAIL}
              </a>
              . We will respond within 30 days.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-slate-900 mb-3">9. Children's Privacy</h2>
            <p className="text-slate-600 leading-relaxed">
              SuperLocalSEO is a business-to-business service. We do not knowingly collect personal
              data from individuals under 18. If you believe a minor has created an account, please
              contact us and we will delete it promptly.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-slate-900 mb-3">10. Changes to This Policy</h2>
            <p className="text-slate-600 leading-relaxed">
              We may update this Privacy Policy from time to time. When we do, we'll update the
              "Effective" date at the top and, for material changes, send an email notification to
              registered users. Continued use of the platform after changes become effective
              constitutes acceptance.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-slate-900 mb-3">11. Contact</h2>
            <p className="text-slate-600 leading-relaxed">
              Questions about this policy? Email us at{' '}
              <a href={`mailto:${CONTACT_EMAIL}`} className="text-brand-500 hover:underline">
                {CONTACT_EMAIL}
              </a>
              .
            </p>
          </section>
        </div>
      </main>

      <footer className="border-t border-slate-100 py-8 px-6 text-center text-sm text-slate-500">
        <p>© {new Date().getFullYear()} SuperLocalSEO. All rights reserved.</p>
        <p className="mt-2 flex items-center justify-center gap-4">
          <Link to="/privacy" className="hover:text-slate-900">Privacy Policy</Link>
          <Link to="/terms" className="hover:text-slate-900">Terms of Service</Link>
          <a href={`mailto:${CONTACT_EMAIL}`} className="hover:text-slate-900">{CONTACT_EMAIL}</a>
        </p>
      </footer>
    </div>
  );
}
