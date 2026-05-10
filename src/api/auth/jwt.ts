import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../../../config';

export interface AuthPayload { tenantId: string; role: 'admin' | 'operator' | 'viewer'; sub: string; }

declare global { namespace Express { interface Request { auth?: AuthPayload; } } }

export function authenticate(req: Request, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) { res.status(401).json({ error: 'Missing Authorization header' }); return; }
  try { req.auth = jwt.verify(header.slice(7), config.auth.jwtSecret) as AuthPayload; next(); }
  catch { res.status(401).json({ error: 'Invalid or expired token' }); }
}

export function authorize(...roles: AuthPayload['role'][]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.auth) { res.status(401).json({ error: 'Not authenticated' }); return; }
    if (!roles.includes(req.auth.role)) { res.status(403).json({ error: 'Insufficient permissions' }); return; }
    next();
  };
}

export function generateToken(payload: AuthPayload): string {
  return jwt.sign(payload, config.auth.jwtSecret, { expiresIn: config.auth.jwtExpiry });
}
