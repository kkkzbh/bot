import { type CampusOwnerIdentity } from '../../src/plugins/campus-auth-core/types.js';

export function owner(id = '10001', channelId = 'private:10001'): CampusOwnerIdentity {
  return { ownerKey: `onebot:${id}`, platform: 'onebot', qqUserId: id, channelId };
}
