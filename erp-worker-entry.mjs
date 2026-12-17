import {WorkerEntrypoint} from 'cloudflare:workers';
import {notificationSummary} from './erp-notification-counts.mjs';

// Existing HTTP handler, scheduled jobs and Durable Object stay unchanged.
export {default, ProductionScheduleGuard} from './cloudflare-worker-green-wave-c22f-FULL-UPDATED.js';

// Named service binding only. No public route and no caller-selectable role or tenant.
export class VicNotificationCounts extends WorkerEntrypoint {
  fetch(request) { return notificationSummary(request, this.env); }
}
