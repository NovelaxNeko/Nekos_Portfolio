import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { closeDb, initDb, setSecretSetting, setSetting } from '../db.js';

const rl = createInterface({ input: stdin, output: stdout });

async function askHidden(question: string): Promise<string> {
    stdout.write(question);
    const wasRaw = stdin.isRaw;
    stdin.setRawMode?.(true);
    return new Promise((resolve) => {
        let value = '';
        const onData = (chunk: Buffer) => {
            for (const character of chunk.toString('utf8')) {
                if (character === '\r' || character === '\n') {
                    stdin.setRawMode?.(wasRaw ?? false);
                    stdin.off('data', onData);
                    stdout.write('\n');
                    resolve(value);
                    return;
                }
                if (character === '\u0003') process.exit(130);
                if (character === '\u007f' || character === '\b') value = value.slice(0, -1);
                else if (character >= '\u0020') value += character;
            }
        };
        stdin.on('data', onData);
    });
}

async function main(): Promise<void> {
    await initDb();
    const siteKey = (await rl.question('Turnstile site key: ')).trim();
    const secretKey = (await askHidden('Turnstile secret key (hidden): ')).trim();
    if (!siteKey || !secretKey) throw new Error('Both keys are required.');
    if (siteKey.length > 100 || secretKey.length > 200) throw new Error('A Turnstile key is too long.');
    await setSetting('turnstile_site_key', siteKey);
    await setSecretSetting('turnstile_secret_key', secretKey);
    console.log('Turnstile keys saved. The secret is encrypted in MariaDB.');
}

main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
}).finally(async () => {
    rl.close();
    await closeDb();
});
