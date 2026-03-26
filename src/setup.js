const readline = require('readline');
const { createUser } = require('./auth');

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

function question(prompt) {
  return new Promise((resolve) => rl.question(prompt, resolve));
}

(async () => {
  const username = await question('Admin username: ');
  const password = await question('Admin password: ');
  createUser(username.trim(), password.trim(), 'admin');
  console.log('✓ Pulsight admin user created.');
  rl.close();
})();
