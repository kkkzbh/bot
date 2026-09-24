import { AdminRuntimeManager } from '../plugins/admin-api/server.js';
import { AdminAccessPolicy } from '../plugins/shared/internal-access-policy.js';
import { ApplicationControl } from './application.js';
import { createControlServer } from './http.js';

const origins = ['QQBOT_ADMIN_ORIGIN', 'QQBOT_ADMIN_SSH_ORIGIN'].map((name) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
});
const server = createControlServer({
  application: new ApplicationControl(new AdminRuntimeManager({ rootDir: process.cwd() })),
  accessPolicy: new AdminAccessPolicy(origins),
  upstreamPort: 5141,
});
server.listen(5140, '127.0.0.1');
