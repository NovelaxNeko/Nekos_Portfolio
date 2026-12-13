import http from 'node:http';
import next from 'next';

const dev = process.env.NODE_ENV !== 'production';
const hostname = process.env.HOST || '127.0.0.1';
const port = Number.parseInt(process.env.PORT || '3000', 10);
const app = next({ dev, hostname, port });
const handle = app.getRequestHandler();

app.prepare()
    .then(() => {
        const server = http.createServer((request, response) => {
            // Node exposes request headers as a null-prototype object. Next's
            // nonce/dynamic-rendering path currently expects a normal object.
            // Copying it preserves every header and avoids that incompatibility.
            request.headers = { ...request.headers };
            handle(request, response);
        });

        server.listen(port, hostname, () => {
            console.log(`NovelaxNeko web listening on http://${hostname}:${port}`);
        });
    })
    .catch((error) => {
        console.error(error);
        process.exit(1);
    });
