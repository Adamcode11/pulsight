const { stmts } = require('../db');
const { dispatchNotification } = require('./notify');

const cooldowns = new Map();

function compare(value, operator, threshold) {
  if (operator === 'gt') return value > threshold;
  if (operator === 'gte') return value >= threshold;
  if (operator === 'lt') return value < threshold;
  if (operator === 'lte') return value <= threshold;
  if (operator === 'eq') return value === threshold;
  return false;
}

function evaluateAlertRules(hostId, metrics) {
  const rules = stmts.getAlertRules.all();
  const now = Date.now();

  for (const rule of rules) {
    if (!rule.enabled) continue;
    const metricValue = metrics[rule.metric];
    if (!Number.isFinite(metricValue)) continue;
    const triggered = compare(metricValue, rule.operator, rule.threshold);
    if (!triggered) continue;

    const lastFired = cooldowns.get(rule.id) || 0;
    if (now - lastFired < (rule.cooldown_seconds || 600) * 1000) continue;

    cooldowns.set(rule.id, now);

    const alert = {
      host_id: hostId,
      ts: now,
      severity: rule.severity || 'warning',
      metric: rule.metric,
      message: rule.name,
      value: metricValue,
      threshold: rule.threshold,
      acknowledged: 0,
    };

    stmts.insertAlert.run(alert);
    dispatchNotification({
      host: hostId,
      severity: alert.severity,
      metric: alert.metric,
      message: alert.message,
      value: alert.value,
      threshold: alert.threshold,
      timestamp: alert.ts,
    });
  }
}

module.exports = { evaluateAlertRules };
