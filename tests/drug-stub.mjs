/* A stand-in for the NLM Clinical Tables service (RxTerms drug names and drug ingredients), for tests.
   node tests/drug-stub.mjs [port]   — then start the app with DRUG_API_BASE=http://localhost:<port> */
import { createServer } from 'node:http';

const DRUGS = [
  ['METFORMIN (Oral Pill)', [' 500 mg Tab', ' 850 mg Tab', '1000 mg Tab ER'], ['861007', '861004', '861010']],
  ['METFORMIN (Oral Liquid)', ['500 mg/5mL Soln'], ['861025']],
  ['SILVER SULFADIAZINE (Topical)', ['1 % Cream'], ['106848']],
  ['CEPHALEXIN (Oral Pill)', ['250 mg Cap', '500 mg Cap'], ['309112', '309114']],
  ['Keflex (Oral Pill)', ['500 mg Cap'], ['309113']],
  ['LISINOPRIL (Oral Pill)', ['10 mg Tab', '20 mg Tab'], ['314076', '314077']],
];
const INGREDIENTS = [['7980', 'Penicillin G'], ['723', 'Amoxicillin'], ['10180', 'Sulfamethoxazole'], ['2193', 'Cephalexin'], ['5640', 'Ibuprofen']];

export function startStub(port = 0, { fail = () => false } = {}) {
  const srv = createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (fail(u)) { res.writeHead(503); return res.end('unavailable'); }
    const t = (u.searchParams.get('terms') || '').toLowerCase();
    let out;
    if (u.pathname.endsWith('/rxterms/v3/search')) {
      const hits = DRUGS.filter(([d]) => d.toLowerCase().includes(t));
      out = [hits.length, hits.map(([d]) => d), { STRENGTHS_AND_FORMS: hits.map(([, s]) => s), RXCUIS: hits.map(([, , r]) => r) }, hits.map(([d]) => [d])];
    } else if (u.pathname.endsWith('/drug_ingredients/v3/search')) {
      const hits = INGREDIENTS.filter(([, n]) => n.toLowerCase().includes(t));
      out = [hits.length, hits.map(([c]) => c), null, hits.map(([c, n]) => [c, n])];
    } else { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(out));
  });
  return new Promise((ok) => srv.listen(port, '127.0.0.1', () => ok({ srv, port: srv.address().port })));
}

if (process.argv[1]?.endsWith('drug-stub.mjs')) startStub(Number(process.argv[2]) || 8099).then(({ port }) => console.log('drug stub on', port));
