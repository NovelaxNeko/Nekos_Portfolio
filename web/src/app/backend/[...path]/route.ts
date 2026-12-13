import { NextRequest, NextResponse } from 'next/server';

const INTERNAL_API = process.env.API_INTERNAL_BASE ?? 'http://127.0.0.1:8080';
const SITE_ORIGIN = (process.env.SITE_ORIGIN ?? 'https://novelaxneko.com').replace(/\/$/, '');

interface RouteContext {
    params: Promise<{ path: string[] }>;
}

const FORWARDED_REQUEST_HEADERS = [
    'accept',
    'content-type',
    'cookie',
    'user-agent',
    'x-csrf-token',
    'x-thread-token',
    'cf-connecting-ip',
    'x-forwarded-for',
] as const;

const FORWARDED_RESPONSE_HEADERS = [
    'cache-control',
    'content-disposition',
    'content-type',
    'etag',
    'last-modified',
    'retry-after',
] as const;

async function forward(request: NextRequest, context: RouteContext): Promise<NextResponse> {
    // OLS rewrites Origin while proxying to Next, so it cannot be compared to
    // the public site here. Modern browsers still provide Sec-Fetch-Site; block
    // explicit cross-site browser requests before the private API hop. Admin
    // mutations additionally require a SameSite=Strict cookie and CSRF token.
    if (request.headers.get('sec-fetch-site') === 'cross-site') {
        return NextResponse.json({ error: 'bad_origin' }, { status: 403 });
    }

    const { path } = await context.params;
    const encodedPath = path.map((segment) => encodeURIComponent(segment)).join('/');
    const target = new URL(encodedPath, `${INTERNAL_API.replace(/\/$/, '')}/`);
    target.search = request.nextUrl.search;

    const headers = new Headers();
    for (const name of FORWARDED_REQUEST_HEADERS) {
        const value = request.headers.get(name);
        if (value) headers.set(name, value);
    }

    // The API continues to enforce its origin allowlist and CSRF token. OLS
    // drops Origin on its API proxy, so this same-origin bridge supplies the
    // already-validated public site origin over the private loopback hop.
    headers.set('origin', SITE_ORIGIN);

    const hasBody = !['GET', 'HEAD'].includes(request.method);

    try {
        const upstream = await fetch(target, {
            method: request.method,
            headers,
            body: hasBody ? await request.arrayBuffer() : undefined,
            cache: 'no-store',
            redirect: 'manual',
            signal: AbortSignal.timeout(15_000),
        });

        const responseHeaders = new Headers();
        for (const name of FORWARDED_RESPONSE_HEADERS) {
            const value = upstream.headers.get(name);
            if (value) responseHeaders.set(name, value);
        }

        const cookieHeaders = (upstream.headers as Headers & { getSetCookie?: () => string[] })
            .getSetCookie?.() ?? [];
        if (cookieHeaders.length > 0) {
            for (const cookie of cookieHeaders) responseHeaders.append('set-cookie', cookie);
        } else {
            const cookie = upstream.headers.get('set-cookie');
            if (cookie) responseHeaders.set('set-cookie', cookie);
        }

        responseHeaders.set('cache-control', 'no-store');
        const emptyBody = request.method === 'HEAD' || [204, 304].includes(upstream.status);

        return new NextResponse(emptyBody ? null : upstream.body, {
            status: upstream.status,
            headers: responseHeaders,
        });
    } catch {
        return NextResponse.json({ error: 'upstream_unavailable' }, {
            status: 502,
            headers: { 'cache-control': 'no-store' },
        });
    }
}

export const dynamic = 'force-dynamic';

export { forward as GET, forward as POST, forward as PUT, forward as PATCH, forward as DELETE, forward as HEAD };

export function OPTIONS(): NextResponse {
    return new NextResponse(null, { status: 204, headers: { Allow: 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS' } });
}
