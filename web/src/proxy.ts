import { NextResponse, type NextRequest } from 'next/server';

/**
 * Per-request CSP nonce. Next reads the nonce from the request-side CSP and
 * stamps it onto its bootstrap scripts. Turnstile is loaded by that trusted
 * bootstrap and propagates the nonce to its own resources.
 */
export function proxy(request: NextRequest) {
    const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
    const isDev = process.env.NODE_ENV === 'development';

    const csp = [
        "default-src 'self'",
        `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' https://challenges.cloudflare.com ${isDev ? "'unsafe-eval'" : ''}`,
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: https://i.ytimg.com",
        "font-src 'self'",
        `connect-src 'self'${isDev ? ' ws: http://localhost:3000' : ''}`,
        'frame-src https://www.youtube-nocookie.com https://sketchfab.com https://challenges.cloudflare.com',
        "frame-ancestors 'none'",
        "base-uri 'none'",
        "form-action 'self'",
        "object-src 'none'",
        ...(isDev ? [] : ['upgrade-insecure-requests']),
    ].join('; ').replace(/\s{2,}/g, ' ').trim();

    const requestHeaders = new Headers(request.headers);
    requestHeaders.set('x-nonce', nonce);
    requestHeaders.set('Content-Security-Policy', csp);

    const response = NextResponse.next({ request: { headers: requestHeaders } });
    response.headers.set('Content-Security-Policy', csp);
    return response;
}

export const config = {
    matcher: [{
        source: '/((?!_next/static|_next/image|favicon.ico|img/).*)',
        missing: [
            { type: 'header', key: 'next-router-prefetch' },
            { type: 'header', key: 'purpose', value: 'prefetch' },
        ],
    }],
};
