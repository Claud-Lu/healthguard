import { evidenceRecord, type HealthGuardEvent } from '@health-guard/core';

// Compare client clock with client clock. A queued failure can arrive hours later.
function closeToFailure(sample: unknown, failure: unknown): boolean {
  return typeof sample === 'number' && typeof failure === 'number'
    && sample > 0 && failure > 0 && Math.abs(sample - failure) <= 2000;
}

function responseStatus(code: unknown): boolean {
  return (typeof code === 'number' && code >= 100) || (typeof code === 'string' && /^\d{3}$/.test(code.trim()));
}

function present(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

/** Per occurrence, before issue grouping. Ambiguous evidence stays actionable. */
export function isOfflineRequest(event: HealthGuardEvent): boolean {
  if (event.type !== 'http' && event.type !== 'error') return false;
  const context = event.context ?? {};
  const outage = evidenceRecord(context.networkOutage);
  if (event.type === 'http') {
    if (event.success || (event.status !== undefined && event.status !== 0)) return false;
  } else if (event.errorType !== 'request') {
    if (event.errorType !== 'native' || !(
      (present(context.outagePath) && present(context.outageMethod)) ||
      (present(outage.path) && present(outage.method))
    )) return false;
  }

  const report = evidenceRecord(context.networkDiagnostics);
  const sdk = event.networkDiagnostic;
  const original = evidenceRecord(context.originalError);
  const cause = evidenceRecord(report.originalError);
  if (sdk?.category === 'http' || sdk?.category === 'cancelled' ||
      [context, original, cause, outage, report].some(item =>
        [item.status, item.statusCode, item.httpStatus].some(responseStatus)) ||
      [original, cause].some(item => item.dioType === 'badResponse' || item.dioType === 'cancel')) return false;

  // Detailed failure-time evidence takes priority over a second SDK sample.
  if (context.networkDiagnostics !== undefined) {
    const network = evidenceRecord(report.networkAtFailure);
    return evidenceRecord(report.assessment).category === 'network_unavailable'
      && network.available === true && network.online === false && network.connected === false
      && network.transport === 'none' && network.validated !== true
      && closeToFailure(network.sampledAt, report.failedAt);
  }

  // Web snapshots may omit transport. A category alone is insufficient.
  return sdk?.category === 'offline' && sdk.networkAvailability === 'available'
    && sdk.network.online === false && sdk.network.validated !== true
    && (sdk.network.transport === 'none' || (sdk.network.transport === undefined && event.platform !== 'flutter'))
    && (sdk.sampledAt === undefined || closeToFailure(sdk.sampledAt, event.timestamp));
}
