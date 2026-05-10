import { EventEmitter } from 'events';
import pino from 'pino';
import { TelemetryEvent } from '../../core/schema/types';
import { costAnalyzer } from '../../intelligence/cost/analyzer';
import { loopDetector } from '../../intelligence/loop-detection/detector';
import { abuseDetector } from '../../intelligence/abuse/detector';
import { kafkaClient, TOPICS } from '../../ingestion/kafka/client';

const logger = pino({ name: 'runtime-engine' });

export interface RuntimeAlert {
  id: string;
  type: 'loop' | 'abuse' | 'cost_anomaly' | 'risk_threshold';
  severity: 'low' | 'medium' | 'high' | 'critical';
  tenantId: string;
  message: string;
  data: unknown;
  timestamp: string;
  acknowledged: boolean;
}

export class RuntimeEngine extends EventEmitter {
  private alerts: Map<string, RuntimeAlert> = new Map();
  private isRunning = false;
  private processingInterval: NodeJS.Timeout | null = null;

  async start(): Promise<void> {
    if (this.isRunning) return;
    await kafkaClient.subscribe('trident-runtime-engine', [TOPICS.INTELLIGENCE_ALERTS, TOPICS.COST_EVENTS], this.handleMessage.bind(this));
    this.processingInterval = setInterval(() => this.runPeriodicAnalysis(), 30000);
    this.isRunning = true;
    logger.info('Runtime engine started');
  }

  async stop(): Promise<void> { if (this.processingInterval) clearInterval(this.processingInterval); this.isRunning = false; }

  private async handleMessage(payload: any): Promise<void> {
    if (!payload.message.value) return;
    const data = JSON.parse(payload.message.value.toString());
    if (payload.topic === TOPICS.INTELLIGENCE_ALERTS && data.type === 'retry_pattern') {
      const event = data.event as TelemetryEvent;
      const loop = loopDetector.trackCall(event);
      if (loop) this.createAlert({ type: 'loop', severity: loop.callCount > 20 ? 'critical' : loop.callCount > 10 ? 'high' : 'medium', tenantId: event.tenantId, message: `Retry loop: ${loop.path.join(' -> ')} (${loop.callCount} iterations)`, data: loop });
    }
    if (payload.topic === TOPICS.COST_EVENTS) costAnalyzer.ingestCostEvent(data);
  }

  private async runPeriodicAnalysis(): Promise<void> {
    try {
      for (const loop of loopDetector.getActiveLoops()) {
        if (loop.callCount > 50) this.createAlert({ type: 'loop', severity: 'critical', tenantId: loop.id.split(':')[1] ?? 'unknown', message: `Persistent loop: ${loop.path.join(' -> ')} with ${loop.callCount} calls`, data: loop });
      }
      for (const pattern of abuseDetector.getDetectedPatterns()) {
        if (pattern.severity === 'critical' || pattern.severity === 'high') this.createAlert({ type: 'abuse', severity: pattern.severity, tenantId: pattern.tenantId, message: `Abuse: ${pattern.patternType} (confidence: ${(pattern.confidence * 100).toFixed(1)}%)`, data: pattern });
      }
    } catch (err) { logger.error({ err }, 'Periodic analysis failed'); }
  }

  private createAlert(params: Omit<RuntimeAlert, 'id' | 'timestamp' | 'acknowledged'>): void {
    const alert: RuntimeAlert = { ...params, id: `alert:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`, timestamp: new Date().toISOString(), acknowledged: false };
    this.alerts.set(alert.id, alert);
    this.emit('alert', alert);
    logger.warn({ alertId: alert.id, type: alert.type, severity: alert.severity }, alert.message);
  }

  getAlerts(tenantId?: string, severity?: string): RuntimeAlert[] {
    let alerts = [...this.alerts.values()];
    if (tenantId) alerts = alerts.filter((a) => a.tenantId === tenantId);
    if (severity) alerts = alerts.filter((a) => a.severity === severity);
    return alerts.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  }

  acknowledgeAlert(alertId: string): boolean { const a = this.alerts.get(alertId); if (a) { a.acknowledged = true; return true; } return false; }

  getStats(): { totalAlerts: number; unacknowledged: number; bySeverity: Record<string, number>; byType: Record<string, number> } {
    const all = [...this.alerts.values()];
    return {
      totalAlerts: all.length, unacknowledged: all.filter((a) => !a.acknowledged).length,
      bySeverity: all.reduce((acc, a) => { acc[a.severity] = (acc[a.severity] ?? 0) + 1; return acc; }, {} as Record<string, number>),
      byType: all.reduce((acc, a) => { acc[a.type] = (acc[a.type] ?? 0) + 1; return acc; }, {} as Record<string, number>),
    };
  }
}

export const runtimeEngine = new RuntimeEngine();
