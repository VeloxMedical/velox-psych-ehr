import type { FastifyInstance } from 'fastify';

/**
 * Every clinical user may open every chart in this practice (small outpatient clinic). Access is limited
 * by role instead: billing never sees psychotherapy notes or draft notes, front desk never sees clinical
 * notes, and psychotherapy notes are readable only by their author. Those rules are enforced in the routes.
 * Kept as a hook point so per-patient restrictions (for example a VIP or staff-member chart) can be added.
 */
export function registerPatientAccess(_app: FastifyInstance) { /* no per-patient restriction */ }
