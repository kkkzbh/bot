import fs from 'node:fs/promises';
import { Agent as HttpsAgent } from 'node:https';
import path from 'node:path';
import webpush from 'web-push';

const PUSH_TIMEOUT_MS = 10_000;

export class PushNotifier {
  constructor({ stateDirectory, subject }) {
    this.stateDirectory = stateDirectory;
    this.subject = subject;
    this.keysPath = path.join(stateDirectory, 'vapid.json');
    this.subscriptionsPath = path.join(stateDirectory, 'push-subscriptions.json');
    this.agent = new HttpsAgent({ family: 4 });
    this.keys = null;
    this.subscriptions = [];
  }

  async initialize() {
    await fs.mkdir(this.stateDirectory, { recursive: true, mode: 0o700 });
    this.keys = await this.readJson(this.keysPath);
    if (!this.keys) {
      this.keys = webpush.generateVAPIDKeys();
      await this.writeJson(this.keysPath, this.keys);
    }
    this.subscriptions = (await this.readJson(this.subscriptionsPath)) ?? [];
    webpush.setVapidDetails(this.subject, this.keys.publicKey, this.keys.privateKey);
  }

  get publicKey() {
    if (!this.keys) throw new Error('Push notifier has not been initialized');
    return this.keys.publicKey;
  }

  async subscribe(subscription) {
    if (!subscription || typeof subscription.endpoint !== 'string' || !subscription.endpoint.startsWith('https://')) {
      throw new Error('Invalid push subscription');
    }
    if (!subscription.keys?.p256dh || !subscription.keys?.auth) {
      throw new Error('Push subscription is missing encryption keys');
    }
    const existing = this.subscriptions.findIndex((item) => item.endpoint === subscription.endpoint);
    if (existing >= 0) this.subscriptions[existing] = subscription;
    else this.subscriptions.push(subscription);
    await this.writeJson(this.subscriptionsPath, this.subscriptions);
  }

  async notify({ title, body, url = '/', tag = 'hbu-webvpn' }) {
    const payload = JSON.stringify({ title, body, url, tag });
    const active = [];
    for (const subscription of this.subscriptions) {
      try {
        await webpush.sendNotification(subscription, payload, {
          TTL: 300,
          urgency: 'high',
          agent: this.agent,
          timeout: PUSH_TIMEOUT_MS,
        });
        active.push(subscription);
      } catch (error) {
        if (error.statusCode !== 404 && error.statusCode !== 410) throw error;
      }
    }
    if (active.length !== this.subscriptions.length) {
      this.subscriptions = active;
      await this.writeJson(this.subscriptionsPath, this.subscriptions);
    }
  }

  async readJson(file) {
    try {
      return JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  async writeJson(file, value) {
    const temporary = `${file}.new`;
    await fs.writeFile(temporary, `${JSON.stringify(value)}\n`, { mode: 0o600 });
    await fs.rename(temporary, file);
  }
}
