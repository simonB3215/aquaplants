// Resume el informe JSON de OWASP ZAP como anotaciones públicas del job (sin iniciar sesión en GitHub).
const fs = require('node:fs');
const [archivo, titulo] = process.argv.slice(2);
let r;
try {
  r = JSON.parse(fs.readFileSync(archivo, 'utf8'));
} catch {
  console.log(`::warning title=${titulo}::No se encontró el informe ${archivo}`);
  process.exit(0);
}
const alertas = (r.site ?? []).flatMap((s) => s.alerts ?? []);
const nivel = (a) => String(a.riskdesc ?? '').split(' ')[0]; // High / Medium / Low / Informational
const cuenta = {};
for (const a of alertas) cuenta[nivel(a)] = (cuenta[nivel(a)] ?? 0) + 1;
const orden = ['High', 'Medium', 'Low', 'Informational'];
const es = { High: 'Alto', Medium: 'Medio', Low: 'Bajo', Informational: 'Informativo' };
console.log(`::notice title=${titulo}: resumen::${orden.map((k) => `${es[k]}: ${cuenta[k] ?? 0}`).join(' · ')} (tipos de alerta)`);
const detalle = alertas
  .filter((a) => ['High', 'Medium', 'Low'].includes(nivel(a)))
  .sort((a, b) => orden.indexOf(nivel(a)) - orden.indexOf(nivel(b)))
  .map((a) => `[${es[nivel(a)]}] ${a.name} (${a.count ?? a.instances?.length ?? '?'} instancias, CWE-${a.cweid})`);
if (detalle.length) console.log(`::notice title=${titulo}: alertas::${detalle.join('%0A')}`);
