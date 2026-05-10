import WebSocket, { WebSocketServer } from 'ws';
import { IncomingMessage } from 'http';
import pino from 'pino';
import { config } from '../../../config';
import { runtimeEngine, RuntimeAlert } from '../engine/runtime';

const logger = pino({ name: 'event-streams' });

type StreamChannel = 'alerts' | 'graph_updates' | 'cost_events' | 'loop_detections' | 'abuse_patterns';

export class EventStreamServer {
  private wss: WebSocketServer | null = null;
  private clients: Map<WebSocket, { tenantId: string; channels: Set<string> }> = new Map();

  start(): void {
    this.wss = new WebSocketServer({ port: config.api.wsPort });
    this.wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
      this.clients.set(ws, { tenantId: '', channels: new Set() });
      ws.on('message', (data: Buffer) => { try { this.handleClientMessage(ws, JSON.parse(data.toString())); } catch { ws.send(JSON.stringify({ error: 'Invalid message' })); } });
      ws.on('close', () => this.clients.delete(ws));
      ws.on('error', () => this.clients.delete(ws));
      ws.send(JSON.stringify({ type: 'connected', message: 'BGI Trident 13Agents Event Stream', availableChannels: ['alerts', 'graph_updates', 'cost_events', 'loop_detections', 'abuse_patterns'] }));
    });
    runtimeEngine.on('alert', (alert: RuntimeAlert) => this.broadcast('alerts', alert.tenantId, { type: 'alert', data: alert }));
    logger.info({ port: config.api.wsPort }, 'Event stream server started');
  }

  stop(): void { if (this.wss) { for (const [ws] of this.clients) ws.close(); this.wss.close(); } }

  private handleClientMessage(ws: WebSocket, msg: any): void {
    const sub = this.clients.get(ws); if (!sub) return;
    if (msg.action === 'subscribe') { if (msg.tenantId) sub.tenantId = msg.tenantId; if (msg.channel) sub.channels.add(msg.channel); ws.send(JSON.stringify({ type: 'subscribed', tenantId: sub.tenantId, channels: [...sub.channels] })); }
    else if (msg.action === 'unsubscribe') { if (msg.channel) sub.channels.delete(msg.channel); }
    else if (msg.action === 'ping') ws.send(JSON.stringify({ type: 'pong', timestamp: new Date().toISOString() }));
  }

  broadcast(channel: StreamChannel, tenantId: string, data: any): void {
    for (const [ws, sub] of this.clients) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      if (sub.tenantId && sub.tenantId !== tenantId) continue;
      if (sub.channels.size > 0 && !sub.channels.has(channel)) continue;
      try { ws.send(JSON.stringify({ channel, ...data })); } catch {}
    }
  }

  getConnectionCount(): number { return this.clients.size; }
}

export const eventStreamServer = new EventStreamServer();
