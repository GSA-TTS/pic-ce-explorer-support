// Manage which email addresses can look up an agency's sign-in. Run it where
// the app runs, so it reaches the app's database:
//   node access-emails.cjs add < emails.csv      add the lines on standard input
//   node access-emails.cjs remove < emails.csv   remove them
//   node access-emails.cjs list                  print what is on file
// Each line names one agency and one or more addresses:
//   DOI, first@agency.gov; second@agency.gov
const { Pool } = require('pg');
const { databaseOptions, loadAgencies } = require('./hosting.cjs');
const { PostgresAccessList, parseLines } = require('./access.cjs');

async function main(command) {
  if (!['add', 'remove', 'list'].includes(command)) throw new Error('Usage: node access-emails.cjs add|remove|list');
  let pairs = [];
  if (command !== 'list') {
    const chunks = []; for await (const chunk of process.stdin) chunks.push(chunk);
    const parsed = parseLines(Buffer.concat(chunks).toString('utf8'), loadAgencies());
    // Nothing is changed unless every line is understood.
    if (parsed.errors.length) throw new Error(`Nothing changed.\n${parsed.errors.join('\n')}`);
    if (!parsed.pairs.length) throw new Error('Nothing changed: no lines on standard input.');
    pairs = parsed.pairs;
  }
  const pool = new Pool(databaseOptions());
  try {
    const list = new PostgresAccessList(pool);
    await list.initialize();
    if (command === 'add') console.log(`Added ${await list.add(pairs)} of ${pairs.length}; the rest were already on file.`);
    if (command === 'remove') console.log(`Removed ${await list.remove(pairs)} of ${pairs.length}.`);
    if (command === 'list') for (const { agency, email } of await list.list()) console.log(`${agency},${email}`);
  } finally { await pool.end(); }
}

main(process.argv[2]).catch(error => { console.error(error.message); process.exitCode = 1; });
