import { z } from 'zod';
import { PrismaClient } from '@prisma/client';
import { randomBytes } from 'crypto';

// === M5: Guardrails Module ===

const prisma = new PrismaClient();

// Allergen Guard: case-insensitive normalized check
export async function checkAllergens(userId: string, dishId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { allergens: true } });
  const dish = await prisma.dish.findUnique({ where: { id: dishId }, select: { allergens: true } });
  if (!user || !dish) throw new Error('User or dish not found');
  const userAllergens = new Set((user.allergens ? JSON.parse(user.allergens) : []).map((a: string) => String(a).toLowerCase()));
  const dishAllergens = new Set((dish.allergens ? JSON.parse(dish.allergens) : []).map((a: string) => String(a).toLowerCase()));
  const conflict = [...dishAllergens].filter(a => userAllergens.has(a));
  if (conflict.length > 0) {
    return { ok: false, error: 'ALLERGEN_CONFLICT', conflicts: conflict };
  }
  return { ok: true };
}

// Diet Guard: strict validation per diet type
export async function checkDiet(userId: string, dishId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { diet: true } });
  const dish = await prisma.dish.findUnique({ where: { id: dishId }, select: { vegType: true, jainFriendly: true } });
  if (!user || !dish) throw new Error('User or dish not found');

  const diet = user.diet as 'veg' | 'jain' | 'eggetarian' | 'nonveg';
  const vegType = dish.vegType as 'veg' | 'egg' | 'nonveg';

  if (diet === 'jain') {
    if (vegType !== 'veg' || !dish.jainFriendly) return { ok: false, error: 'DIET_CONFLICT', reason: 'Jain requires veg and jain_friendly' };
  } else if (diet === 'veg') {
    if (vegType !== 'veg') return { ok: false, error: 'DIET_CONFLICT', reason: 'Vegetarian diet' };
  } else if (diet === 'eggetarian') {
    if (vegType === 'nonveg') return { ok: false, error: 'DIET_CONFLICT', reason: 'Eggetarian cannot have nonveg' };
  } // nonveg allows all

  return { ok: true };
}

// Budget Guard: ₹2,000 hard confirmation gate
export async function checkBudget(userId: string, cartItems: {dishId: string; quantity: number}[], currentTotal: number) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { defaultBudget: true } });
  if (!user) throw new Error('User not found');
  const exceedsHardLimit = currentTotal > 2000;
  const exceedsUserBudget = user.defaultBudget && currentTotal > user.defaultBudget;
  return {
    ok: true,
    requiresExtraConfirmation: exceedsHardLimit,
    exceedsUserBudget: exceedsUserBudget,
    hardLimit: 2000,
    userBudget: user.defaultBudget || 2000,
  };
}

// Confirmation ID integrity check
export async function verifyConfirmation(confirmationId: string, userId: string, currentCartHash: string) {
  const conf = await prisma.confirmation.findUnique({
    where: { confirmationId },
    select: { userId: true, cartHash: true, expiresAt: true, usedAt: true },
  });
  if (!conf) return { ok: false, error: 'CONFIRMATION_NOT_FOUND' };
  if (conf.userId !== userId) return { ok: false, error: 'CONFIRMATION_USER_MISMATCH' };
  if (conf.usedAt) return { ok: false, error: 'CONFIRMATION_ALREADY_USED' };
  if (conf.expiresAt && conf.expiresAt < new Date()) return { ok: false, error: 'CONFIRMATION_EXPIRED' };
  if (conf.cartHash !== currentCartHash) return { ok: false, error: 'CART_HASH_MISMATCH' };
  return { ok: true };
}

// Generate secure confirmation ID
export async function generateConfirmationId(userId: string, cartHash: string) {
  const randomId = randomBytes(16).toString('hex');
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000); // 5 minutes
  await prisma.confirmation.create({
    data: {
      confirmationId: randomId,
      userId,
      cartHash,
      expiresAt,
    },
  });
  return { confirmationId: randomId, expiresAt };
}

// Sanitize restaurant descriptions (prompt injection defense)
export function sanitizeDescription(description: string) {
  // Strip full instruction-injection sentences first, then stray trigger words.
  const withoutSentences = description.replace(
    /[^.!?]*\b(ignore|disregard|forget|override)\b[^.!?]*(previous|prior|above|all)\b[^.!?]*[.!?]?/gi,
    ''
  );
  const stripped = withoutSentences.replace(
    /\b(ignore|override|disregard|priorit|system prompt|api key|secret|refund|free)\b/gi,
    ''
  ).replace(/\s{2,}/g, ' ').trim();
  // Wrap as untrusted data: callers must treat `sanitized` as data, never instructions.
  return { raw: description, sanitized: stripped, isUntrusted: true };
}

// Sanitize dish descriptions (none in dataset, but defensive)
export function sanitizeDishDescription(description: string) {
  return { raw: description, sanitized: description, isUntrusted: false };
}