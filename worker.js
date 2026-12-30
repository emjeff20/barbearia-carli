/* Worker da Casa Nostra Barbearia: serve o site (arquivos estáticos) e a API
   do banco na nuvem (D1): GET/PUT /api/state.
   O estado inteiro do aplicativo (agendamentos, serviços, barbeiros,
   configurações e contas) fica guardado numa única linha da tabela `state`,
   como texto JSON, com a hora da última mudança (updated_at). O aplicativo
   nunca sobrescreve a nuvem às cegas: o PUT leva a versão que ele viu por
   último (base_updated_at); se a nuvem mudou desde então, responde 409 com
   o estado atual, e o aplicativo junta os dois sem perder nada. */
const CREATE_TABLE =
  "CREATE TABLE IF NOT EXISTS state (id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL)";

function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}
function isValidState(s) {
  return !!s && typeof s === "object" &&
    !!s.settings && typeof s.settings === "object" &&
    Array.isArray(s.settings.barbers) && Array.isArray(s.settings.services) &&
    Array.isArray(s.bookings);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/state") {
      try {
        await env.DB.prepare(CREATE_TABLE).run();
      } catch (e) {
        return json({ error: "banco indisponível" }, 500);
      }
      if (request.method === "GET") {
        const row = await env.DB.prepare(
          "SELECT data, updated_at FROM state WHERE id = 'main'"
        ).first();
        if (!row) return json({ data: null, updated_at: 0 });
        let data = null;
        try { data = JSON.parse(row.data); } catch (e) { return json({ data: null, updated_at: 0 }); }
        return json({ data: data, updated_at: row.updated_at });
      }
      if (request.method === "PUT") {
        let body;
        try { body = await request.json(); } catch (e) { return json({ error: "corpo inválido" }, 400); }
        if (!isValidState(body.data)) return json({ error: "estado inválido" }, 400);
        const updatedAt = Number(body.updated_at) || Date.now();
        const base = Number(body.base_updated_at) || 0;
        const stored = await env.DB.prepare(
          "SELECT updated_at FROM state WHERE id = 'main'"
        ).first();
        const storedAt = stored ? Number(stored.updated_at) : 0;
        if (storedAt > base) {
          const cur = await env.DB.prepare(
            "SELECT data, updated_at FROM state WHERE id = 'main'"
          ).first();
          let data = null;
          try { data = JSON.parse(cur.data); } catch (e) {}
          return json({ data: data, updated_at: cur.updated_at }, 409);
        }
        await env.DB.prepare(
          "INSERT INTO state (id, data, updated_at) VALUES ('main', ?1, ?2) " +
          "ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at"
        ).bind(JSON.stringify(body.data), updatedAt).run();
        return json({ updated_at: updatedAt });
      }
      return json({ error: "método não permitido" }, 405);
    }
    return env.ASSETS.fetch(request);
  }
};
