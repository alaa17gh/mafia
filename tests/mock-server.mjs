// Local stand-in for Supabase's REST endpoint, for browser testing only.
// POST /rest/v1/rpc/<fn> runs the same SQL function as the anon role.
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import pg from 'pg'

const DIST = process.argv[2]
const pool = new pg.Pool({ host: '/tmp/pg', port: 5544, user: 'postgres', database: 'mafia_test', max: 8 })
pool.on('connect', (c) => c.query('set role anon'))
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }

http.createServer(async (req, res) => {
  const m = req.url.match(/^\/rest\/v1\/rpc\/([a-z_]+)/)
  if (m && req.method === 'POST') {
    let body = ''
    for await (const ch of req) body += ch
    const args = body ? JSON.parse(body) : {}
    const keys = Object.keys(args)
    const sql = `select public.${m[1]}(${keys.map((k, i) => `${k} => $${i + 1}`).join(',')}) as v`
    const vals = keys.map((k) => (args[k] !== null && typeof args[k] === 'object' ? JSON.stringify(args[k]) : args[k]))
    try {
      const { rows } = await pool.query(sql, vals)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(rows[0].v))
    } catch (e) {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ message: e.message, code: e.code, details: null, hint: null }))
    }
    return
  }
  let p = decodeURIComponent(req.url.split('?')[0])
  if (p === '/') p = '/index.html'
  const f = path.join(DIST, p)
  if (f.startsWith(DIST) && fs.existsSync(f) && fs.statSync(f).isFile()) {
    res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' })
    fs.createReadStream(f).pipe(res)
  } else { res.writeHead(404); res.end() }
}).listen(8787, () => console.log('mock on http://localhost:8787'))
