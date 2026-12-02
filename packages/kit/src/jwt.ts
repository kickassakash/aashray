import { SignJWT, jwtVerify } from 'jose';
import { config } from './config.ts';
import type { Caller } from './service.ts';

const key = new TextEncoder().encode(config.jwtSecret);

export async function signToken(caller: Caller) {
  return new SignJWT({ role: caller.role, tid: caller.tenantId, name: caller.name, email: caller.email })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(caller.userId)
    .setIssuer('insurehub-identity')
    .setIssuedAt()
    .setExpirationTime('8h')
    .sign(key);
}

export async function verifyToken(token: string): Promise<Caller> {
  const { payload } = await jwtVerify(token, key, { issuer: 'insurehub-identity' });
  return {
    userId: payload.sub!,
    role: payload.role as Caller['role'],
    tenantId: payload.tid as string,
    name: payload.name as string,
    email: payload.email as string,
  };
}
