/** @type {import('next').NextConfig} */
const nextConfig = {
    reactStrictMode: true,
    transpilePackages: ['@novelaxneko/contracts'],

    // Do not advertise the framework version.
    poweredByHeader: false,

    async headers() {
        return [
            {
                source: '/:path*',
                headers: [
                    // NOTE: Content-Security-Policy is deliberately NOT set here.
                    // It is emitted per-request by src/proxy.ts, which mints
                    // a fresh nonce each time. A static CSP cannot carry a nonce,
                    // and a nonce-less `script-src 'self'` blocks Next's own
                    // hydration bootstrap - the page renders but nothing works.
                    { key: 'X-Content-Type-Options', value: 'nosniff' },
                    { key: 'X-Frame-Options', value: 'DENY' },
                    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
                    { key: 'Permissions-Policy', value: 'geolocation=(), microphone=(), camera=()' },
                ],
            },
            {
                // The admin and setup routes must never be cached or indexed.
                source: '/:path(admin|setup)/:rest*',
                headers: [
                    { key: 'Cache-Control', value: 'no-store' },
                    { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
                ],
            },
        ];
    },
};

export default nextConfig;
