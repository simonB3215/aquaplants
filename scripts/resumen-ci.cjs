// Resumen de evidencias para la página del job de GitHub Actions ($GITHUB_STEP_SUMMARY):
// pruebas aprobadas, cobertura (backend y frontend, total y archivos críticos de seguridad),
// matriz de permisos y EXPLAIN ANALYZE antes/después de los índices.
const fs = require('node:fs');
const path = require('node:path');
const ev = path.resolve(__dirname, '../docs/evidencias');
const leer = (f) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(ev, f), 'utf8'));
  } catch {
    return null;
  }
};
const pct = (x) => (x ? `${x.pct.toFixed(1)} %` : '—');
const out = ['# Evidencias de pruebas — AquaPlants', ''];

const b = leer('pruebas-backend.json');
if (b) out.push(`**Backend (Jest, PostgreSQL + MongoDB reales):** ${b.aprobadas}/${b.total} aprobadas, ${b.fallidas} fallidas — ${b.ejecutado_en}`, '');

out.push('## Cobertura de código', '', '| Paquete | Líneas | Ramas | Funciones |', '|---|---|---|---|');
for (const [nombre, dir] of [['Backend', 'cobertura-backend'], ['Frontend', 'cobertura-frontend']]) {
  const c = leer(`${dir}/coverage-summary.json`);
  if (c) out.push(`| ${nombre} | ${pct(c.total.lines)} | ${pct(c.total.branches)} | ${pct(c.total.functions)} |`);
}
const cb = leer('cobertura-backend/coverage-summary.json');
if (cb) {
  const criticos = ['services/authService.ts', 'services/acceso.ts', 'middleware/', 'services/auditoria.ts', 'services/configuracionService.ts', 'services/usuarioService.ts', 'services/invitacionService.ts'];
  out.push('', '### Funciones críticas de seguridad (backend)', '', '| Archivo | Líneas | Ramas | Funciones |', '|---|---|---|---|');
  for (const [f, v] of Object.entries(cb)) {
    const rel = f.replace(/\\/g, '/').split('/src/')[1];
    if (rel && criticos.some((k) => rel.startsWith(k))) out.push(`| ${rel} | ${pct(v.lines)} | ${pct(v.branches)} | ${pct(v.functions)} |`);
  }
}

const m = leer('matriz-permisos.json');
if (m) {
  const ok = m.resultados.filter((r) => r.ok).length;
  out.push('', '## Matriz de privilegios (19 funcionalidades × 5 perfiles)', '', `${ok}/${m.resultados.length} celdas correctas (403 exactamente donde la Tabla 48 lo niega).`);
}

const e = leer('explain-indices.json');
if (e) {
  out.push('', `## EXPLAIN ANALYZE — ${e.periodo} (${e.filas_por_tabla.toLocaleString('es-CL')} filas, PostgreSQL ${e.postgresql})`, '', '| Consulta | Sin índices (ms) | Con índices (ms) | Mejora | Índice usado |', '|---|---|---|---|---|');
  for (const r of e.resultados) out.push(`| ${r.consulta} | ${r.sin_indices.ms} | ${r.con_indices.ms} | ${r.mejora} | ${r.con_indices.indices.join(', ')} |`);
}

// Avisos públicos (anotaciones del job): se ven en la página de la ejecución sin iniciar sesión.
const avisos = [];
if (b) avisos.push(['Pruebas backend', `${b.aprobadas}/${b.total} aprobadas, ${b.fallidas} fallidas`]);
for (const [nombre, dir] of [['backend', 'cobertura-backend'], ['frontend', 'cobertura-frontend']]) {
  const c = leer(`${dir}/coverage-summary.json`);
  if (c) avisos.push([`Cobertura ${nombre}`, `líneas ${pct(c.total.lines)} · ramas ${pct(c.total.branches)} · funciones ${pct(c.total.functions)}`]);
}
if (m) avisos.push(['Matriz de privilegios', `${m.resultados.filter((r) => r.ok).length}/${m.resultados.length} celdas correctas`]);
if (e) avisos.push(['EXPLAIN ANALYZE (sin → con índices)', e.resultados.map((r) => `${r.consulta}: ${r.sin_indices.ms} ms → ${r.con_indices.ms} ms (${r.mejora})`).join('%0A')]);
if (process.env.GITHUB_ACTIONS) for (const [t, x] of avisos) console.log(`::notice title=${t}::${x}`);

const texto = out.join('\n') + '\n';
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, texto);
else process.stdout.write(texto);
