import fastifyJwt from '@fastify/jwt';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { ForbiddenError, UnauthorizedError } from '../lib/errors.js';

export type Role = 'MANAGER' | 'VIEWER';

/** What the token carries. `dealershipId` comes ONLY from here — never from the client request (§3). */
export interface AuthContext {
  userId: string;
  dealershipId: string;
  role: Role;
}

interface TokenPayload {
  sub: string;
  dlr: string;
  role: Role;
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: TokenPayload;
    user: TokenPayload;
  }
}

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthContext;
  }
  interface FastifyInstance {
    authenticate: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
    requireRole: (role: Role) => (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
    signToken: (ctx: AuthContext) => string;
  }
}

/**
 * Auth & tenancy guard. Verifies the bearer JWT and resolves the caller's dealership + role.
 * In production the token would be issued by the group's SSO / OIDC provider (A4); for the assignment a
 * dev-only login endpoint signs tokens for seeded users.
 */
export const authPlugin = fp(
  async (app: FastifyInstance, opts: { secret: string; expiresIn: string }) => {
    await app.register(fastifyJwt, { secret: opts.secret, sign: { expiresIn: opts.expiresIn } });

    app.decorateRequest('auth', null as unknown as AuthContext);

    app.decorate('signToken', (ctx: AuthContext) =>
      app.jwt.sign({ sub: ctx.userId, dlr: ctx.dealershipId, role: ctx.role }),
    );

    app.decorate('authenticate', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const payload = await request.jwtVerify<TokenPayload>();
        if (!payload.sub || !payload.dlr || !payload.role) throw new Error('incomplete token');
        request.auth = { userId: payload.sub, dealershipId: payload.dlr, role: payload.role };
        // Every subsequent log line for this request carries the tenant and the (pseudonymous) user id.
        request.log = request.log.child({ dealershipId: payload.dlr, userId: payload.sub });
        reply.log = request.log; // Fastify writes "request completed" through reply.log
      } catch {
        throw new UnauthorizedError('Missing or invalid access token');
      }
    });

    app.decorate('requireRole', (role: Role) => async (request: FastifyRequest) => {
      if (request.auth?.role !== role) throw new ForbiddenError(`This action requires the ${role} role`);
    });
  },
  { name: 'auth' },
);
