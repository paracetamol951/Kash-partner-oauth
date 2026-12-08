import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const localOrigin = 'http://127.0.0.1:8786';
const cookieName = 'kash_partner_oauth_demo';
const resourcePath = '/api/partner/v1';
const readScope = 'orders.drafts.read';
const createScope = 'orders.drafts.create';
const catalogScope = 'catalog.read';
const sampleReference = 'demo-oauth-001';
const sessionLifetime = 60 * 60 * 1000;
const consentLifetime = 10 * 60 * 1000;
const css = readFileSync(new URL('./style.css', import.meta.url));
const orderStates = new Map(Object.entries({
    open: 'À valider', quote: 'Devis', validated: 'Validée', paid: 'Encaissée', cancelled: 'Annulée',
    unconfirmed: 'Non confirmée', unavailable: 'Indisponible',
}));
const preparationStates = new Map(Object.entries({ pending: 'En attente', in_preparation: 'En préparation', ready: 'Prête' }));
const random = () => randomBytes(32).toString('base64url');
const positiveId = value => /^[1-9]\d{0,18}$/.test(String(value));
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);

export class DemoError extends Error {
    constructor(message, status) {
        super(message);
        this.status = status;
    }
}

function render(session, { data, pagination } = {}, message = '') {
    const form = (action, label, style = '') => `<form method="post" action="${action}">
        <input type="hidden" name="csrf" value="${session.csrf}">
        <button${style ? ` class="${style}"` : ''} type="submit">${label}</button></form>`;
    const intro = session.token ? `<p>Établissement fictif n° <strong>${escape(session.token.shop)}</strong></p>`
        : '<p>Connectez votre compte Kash.click et choisissez un établissement de test pour consulter les commandes de démonstration.</p>';
    const problem = message ? `<p class="notice" role="status">${escape(message)}</p>` : '';
    let body;
    if (!session.token) {
        body = `<div class="actions">${form('/connect', 'Connecter mon compte Kash.click')}</div>`;
    } else {
        const table = data?.length ? `<div class="table"><table aria-label="Commandes de la démo">
            <thead><tr><th scope="col">Référence</th><th scope="col">Commande</th><th scope="col">État</th></tr></thead>
            <tbody>${data.map(order => `<tr><th scope="row">${escape(order.external_id)}</th><td>${escape(order.id ?? '—')}</td>
                <td>${escape(orderStates.get(order.state) ?? order.state)}${preparationStates.has(order.preparation_status)
                    ? `<small>${escape(preparationStates.get(order.preparation_status))}</small>` : ''}</td></tr>`).join('')}</tbody>
            </table></div>` : '';
        const next = pagination?.next_cursor ? `<a href="/?${escape(new URLSearchParams({ cursor: pagination.next_cursor }))}">Page suivante</a>` : '';
        body = `<section aria-labelledby="orders"><h2 id="orders">Commandes de la démo</h2>${table}
            ${data && !data.length ? '<p>Aucune commande sur cette page.</p>' : ''}
            <div class="actions"><a href="/">Afficher la première page</a>${next}
            ${session.token.canCreate && data?.length === 0 ? form('/sample', 'Créer une commande de démonstration', 'secondary') : ''}</div>
            </section><div class="actions footer">${form('/disconnect', 'Déconnecter la démo', 'secondary')}</div>`;
    }
    return `<!doctype html><html lang="fr"><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1"><title>Démo OAuth · Kash.click</title>
        <link rel="stylesheet" href="/style.css"></head><body><main><p class="brand">Kash.click</p>
        <h1>Démo OAuth</h1>${intro}${problem}${body}</main></body></html>`;
}

export function createDemoServer({ issuer, origin = localOrigin, credentials, request = fetch }) {
    const redirectUri = origin + '/oauth/callback';
    const resource = issuer + resourcePath;
    const host = new URL(origin).host;
    const sessions = new Map();

    function sessionFor(req, res) {
        const now = Date.now();
        for (const [id, session] of sessions) {
            if (session.expires <= now) sessions.delete(id);
        }
        const cookie = (req.headers.cookie ?? '').split('; ').find(part => part.startsWith(cookieName + '='));
        const id = cookie?.slice(cookieName.length + 1);
        if (sessions.has(id)) return sessions.get(id);
        if (sessions.size >= 100) sessions.delete(sessions.keys().next().value);
        const newId = random();
        const session = { csrf: random(), expires: now + sessionLifetime };
        sessions.set(newId, session);
        res.setHeader('Set-Cookie', `${cookieName}=${newId}; Path=/; HttpOnly; SameSite=Lax; Max-Age=3600`);
        return session;
    }

    async function send(path, options) {
        let response;
        try {
            response = await request(new URL(path, issuer), { ...options, redirect: 'error', signal: AbortSignal.timeout(10000) });
        } catch {
            throw new DemoError('Le frontal Kash.click local est indisponible. Réessayez dans un instant.');
        }
        return response;
    }

    async function api(session, path, query, options) {
        const params = new URLSearchParams({ shop_id: session.token.shop, ...query });
        const response = await send(`${resourcePath}${path}?${params}`, {
            ...options, headers: { ...options?.headers, Authorization: 'Bearer ' + session.token.access },
        });
        if (response.status === 401) {
            delete session.token;
            throw new DemoError('La connexion a expiré ou été révoquée. Reconnectez-vous pour réessayer.');
        }
        if (response.status === 403) throw new DemoError('Kash.click a refusé cet accès. Vérifiez les autorisations accordées.');
        if (!response.ok) throw new DemoError(`L’API Kash.click a renvoyé une erreur (HTTP ${response.status}).`, response.status);
        return response.json();
    }

    async function availableProduct(session) {
        let cursor = null;
        do {
            const catalog = await api(session, '/products', cursor ? { cursor, limit: 50 } : { limit: 50 });
            const product = catalog.data.find(item => !item.unavailable && positiveId(item.id));
            if (product) return product.id;
            cursor = catalog.pagination.next_cursor;
        } while (cursor);
        throw new DemoError('Ajoutez un article disponible au catalogue ou choisissez un autre établissement de test.');
    }

    return createServer(async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Content-Security-Policy', `default-src 'none'; style-src 'self'; form-action 'self' ${issuer}; base-uri 'none'; frame-ancestors 'none'`);
        res.setHeader('Referrer-Policy', 'same-origin');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        if (req.headers.host !== host || !req.url?.startsWith('/') || req.url.startsWith('//')) {
            res.writeHead(400).end();
            return;
        }
        const url = URL.parse(req.url, origin);
        if (url?.origin !== origin) { res.writeHead(400).end(); return; }
        if (url.pathname === '/oauth/callback') res.setHeader('Referrer-Policy', 'no-referrer');
        const get = req.method === 'GET';
        if (get && url.pathname === '/style.css') {
            res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' }).end(css);
            return;
        }
        const session = sessionFor(req, res);
        const page = (status, orders, message) => res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' })
            .end(render(session, orders, message));
        const go = target => res.writeHead(303, { Location: target }).end();
        if (session.token?.expires <= Date.now()) {
            delete session.token;
            session.message = 'La connexion a expiré. Reconnectez-vous pour consulter les commandes.';
        }
        try {
            if (get && url.pathname === '/') {
                const message = session.message;
                delete session.message;
                const cursor = url.searchParams.get('cursor');
                const orders = session.token ? await api(session, '/orders/drafts', cursor ? { cursor, limit: 10 } : { limit: 10 }) : undefined;
                page(200, orders, message);
                return;
            }
            if (get && url.pathname === '/oauth/callback') {
                const flow = session.flow;
                const query = url.searchParams;
                if (!flow || flow.expires <= Date.now() || query.getAll('iss').length !== 1 || query.get('iss') !== issuer
                    || query.getAll('state').length !== 1 || query.get('state') !== flow.state) {
                    page(400, undefined, 'Le retour OAuth ne correspond pas à la demande de connexion. Recommencez depuis la démo.');
                    return;
                }
                delete session.flow;
                if (query.get('error') === 'access_denied') {
                    session.message = 'Vous avez refusé la connexion. Vous pouvez relancer le parcours quand vous le souhaitez.';
                    go('/');
                    return;
                }
                if (query.has('error') || query.getAll('code').length !== 1 || !query.get('code')) {
                    throw new DemoError('Kash.click n’a pas accordé de code d’autorisation. Relancez la connexion.');
                }
                const client = credentials();
                const response = await send('/oauth/partner/token', {
                    method: 'POST', headers: {
                        'Content-Type': 'application/x-www-form-urlencoded',
                        Authorization: 'Basic ' + Buffer.from(`${client.client_id}:${client.client_secret}`).toString('base64'),
                    },
                    body: new URLSearchParams({ grant_type: 'authorization_code', code: query.get('code'),
                        redirect_uri: redirectUri, resource, code_verifier: flow.verifier }),
                });
                if (!response.ok) throw new DemoError('L’échange du code OAuth a échoué. Relancez la connexion.');
                const token = await response.json();
                if (token.environment !== 'test' || !positiveId(token.shop_id) || !/^kptest_[a-f0-9]{80}$/.test(token.access_token)
                    || !Number.isSafeInteger(token.expires_in) || token.expires_in <= 0) {
                    throw new DemoError('Kash.click n’a pas confirmé un accès à un établissement de test.');
                }
                const scopes = new Set(token.scope?.split(' '));
                if (!scopes.has(readScope)) {
                    throw new DemoError('Accordez « Suivre les commandes de cette application » pour afficher la liste.');
                }
                session.token = { shop: token.shop_id, access: token.access_token, expires: Date.now() + token.expires_in * 1000,
                    canCreate: scopes.has(catalogScope) && scopes.has(createScope) };
                go('/');
                return;
            }
            if (req.method !== 'POST' || !['/connect', '/sample', '/disconnect'].includes(url.pathname)) {
                page(404, undefined, 'Page introuvable.');
                return;
            }
            if (req.headers.origin !== origin || !/^application\/x-www-form-urlencoded(?:;|$)/i.test(req.headers['content-type'] ?? '')) {
                res.writeHead(403).end();
                return;
            }
            let body = '';
            for await (const chunk of req) {
                body += chunk;
                if (body.length > 1024) { res.writeHead(413).end(); return; }
            }
            if (new URLSearchParams(body).get('csrf') !== session.csrf) { res.writeHead(403).end(); return; }
            if (url.pathname === '/connect') {
                delete session.token;
                const verifier = random();
                const state = random();
                session.flow = { verifier, state, expires: Date.now() + consentLifetime };
                const params = new URLSearchParams({
                    client_id: credentials().client_id, redirect_uri: redirectUri, response_type: 'code', resource,
                    scope: [readScope, createScope, catalogScope].join(' '), state,
                    code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
                });
                go(`${issuer}/oauth/partner/authorize?${params}`);
                return;
            }
            if (url.pathname === '/sample') {
                if (!session.token?.canCreate) throw new DemoError('Accordez la lecture du catalogue et la création de commandes pour ajouter un exemple.');
                const existing = await api(session, '/orders/drafts/by-external-reference', { external_id: sampleReference })
                    .catch(error => {
                        if (error instanceof DemoError && error.status === 404) return null;
                        throw error;
                    });
                if (!existing) {
                    const product = await availableProduct(session);
                    await api(session, '/orders/drafts', {}, {
                        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': sampleReference },
                        body: JSON.stringify({ external_id: sampleReference, items: [{ product_id: product, quantity: 1 }] }),
                    });
                }
                session.message = 'La commande de démonstration est disponible.';
            } else {
                delete session.token;
                delete session.flow;
            }
            go('/');
        } catch (error) {
            const message = error instanceof DemoError ? error.message : 'La réponse de Kash.click est inattendue. Réessayez depuis la démo.';
            if (!get || url.pathname === '/oauth/callback') {
                session.message = message;
                go('/');
            } else {
                page(session.token ? 502 : 200, undefined, message);
            }
        }
    });
}

export function demoClientCredentials(credentials) {
    if (!/^kap_test_[a-f0-9]{32}$/.test(credentials?.client_id) || !/^[a-f0-9]{64}$/.test(credentials?.client_secret)) {
        throw new DemoError('Les identifiants OAuth TEST sont invalides.');
    }
    return credentials;
}

function readCredentials() {
    const config = process.env.KASH_OAUTH_DEMO_CREDENTIALS_FILE
        || join(process.env.LOCALAPPDATA || join(homedir(), '.config'), 'Kash.click', 'oauth-demo.json');
    let credentials;
    try {
        credentials = JSON.parse(readFileSync(config, 'utf8'));
    } catch {
        throw new DemoError('Vérifiez KASH_OAUTH_DEMO_CREDENTIALS_FILE et le fichier JSON contenant les identifiants de test.');
    }
    return demoClientCredentials(credentials);
}

export async function runDemo(provideCredentials = readCredentials) {
    let server;
    try {
        const issuer = new URL(process.env.KASH_OAUTH_DEMO_ISSUER ?? 'http://kash.test:8085');
        if (!['http:', 'https:'].includes(issuer.protocol) || !['kash.test', 'localhost', '127.0.0.1'].includes(issuer.hostname)
            || issuer.username || issuer.password || issuer.pathname !== '/' || issuer.search || issuer.hash) {
            throw new DemoError('KASH_OAUTH_DEMO_ISSUER doit être l’origine du frontal Kash.click local.');
        }
        let client;
        server = createDemoServer({ issuer: issuer.origin, credentials: () => client });
        server.listen(8786, '127.0.0.1');
        await once(server, 'listening');
        client = provideCredentials();
        console.log(`Démo OAuth disponible sur ${localOrigin}/`);
    } catch (error) {
        server?.close();
        console.error(error instanceof DemoError ? error.message : error.code === 'EADDRINUSE'
            ? 'Le port 8786 est déjà utilisé.' : 'Impossible de démarrer la démo OAuth locale.');
        process.exitCode = 1;
    }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
    await runDemo();
}
