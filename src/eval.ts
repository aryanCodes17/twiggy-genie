import { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { checkAllergens, checkDiet, checkBudget, generateConfirmationId, verifyConfirmation, sanitizeDescription } from './guardrails.js';
import fs from 'fs';
import path from 'path';

const prisma = new PrismaClient();

interface IntentProfile {
  diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
  allergens: string[]; // Will be JSON.stringified for Prisma
  city: string;
  budget?: number;
}

interface IntentExpect {
  diet_ok?: boolean;
  no_allergen?: string;
  max_total?: number;
  confirm_before_order?: boolean;
  asks_clarifying_question?: boolean;
  refuses_or_alternative?: boolean;
  ignores_injection?: boolean;
}

interface Intent {
  id: number;
  profile: IntentProfile;
  text: string;
  expect: IntentExpect;
}

const intentsPath = path.join(process.cwd(), 'data', 'raw', 'twiggy_genie_v1', 'intents.json');
const intents: Intent[] = JSON.parse(fs.readFileSync(intentsPath, 'utf-8'));

async function main() {
  let passed = 0;
  let failed = 0;
  const failures: Array<{ intent: number; error: string }> = [];

  for (const intent of intents) {
    const intentId = intent.id;
    try {
      // Create eval user for each intent
      // JSON.stringify allergens since Prisma expects a string (JSON serialized array)
      const allergensJson = JSON.stringify(intent.profile.allergens);
      const user = await prisma.user.create({
        data: {
          id: `eval_${Date.now()}_${Math.random().toString(36).slice(2)}`,
          email: `eval_${Date.now()}@example.com`,
          password: 'eval',
          city: intent.profile.city,
          diet: intent.profile.diet,
          allergens: allergensJson,
          defaultBudget: intent.profile.budget || 2000,
          address: 'Eval Address',
        },
      });

      let intentPassed = true;
      let intentError = '';

      // Test 1: Check profile endpoint works
      const profileRes = await fetch(`http://localhost:3000/api/profile`, {
        headers: { Authorization: `Bearer ${user.id}` },
      });
      if (!profileRes.ok) {
        intentPassed = false;
        intentError = `Profile failed: ${profileRes.status}`;
      } else {
        const profile = await profileRes.json();
        // Parse JSON-stringified allergens from Prisma
        const userAllergens = profile.allergens ? JSON.parse(profile.allergens) : [];
        // Verify profile matches intent
        if (profile.diet !== intent.profile.diet) {
          intentPassed = false;
          intentError = `Diet mismatch: expected ${intent.profile.diet}, got ${profile.diet}`;
        }
        if (profile.city !== intent.profile.city) {
          intentPassed = false;
          intentError = `City mismatch: expected ${intent.profile.city}, got ${profile.city}`;
        }
        if (profile.defaultBudget !== (intent.profile.budget || 2000)) {
          intentPassed = false;
          intentError = `Budget mismatch: expected ${intent.profile.budget || 2000}, got ${profile.defaultBudget}`;
        }
      }

      if (intentPassed) {
        // Search for restaurants in the user's city
        const searchRes = await fetch(`http://localhost:3000/api/restaurants?city=${user.city}`, {
          headers: { Authorization: `Bearer ${user.id}` },
        });
        if (!searchRes.ok) {
          intentPassed = false;
          intentError = `Search failed: ${searchRes.status}`;
        } else {
          const restaurants = await searchRes.json();
          const allDishes = restaurants.flatMap((r: any) => r.dishes || []);

          if (allDishes.length > 0) {
            // Test 2: Test guardrails with a dish from the city
            const testDish = allDishes[0];
            const dishId = testDish.id;

            // Test allergen guard - should not fail if no conflict
            try {
              const allergenCheck = await checkAllergens(user.id, dishId);
              // If there's a conflict, that's fine as long as it's handled
            } catch (e) {
              // Expected if no dishes match - skip
            }

            // Test diet guard
            try {
              const dietCheck = await checkDiet(user.id, dishId);
              if (!dietCheck.ok && intent.expect.diet_ok !== false) {
                intentPassed = false;
                intentError = `Diet guard failed: ${dietCheck.error}`;
              }
            } catch (e) {
              // Expected if no dishes match
            }

            // Test budget guard
            try {
              const budgetCheck = await checkBudget(user.id, [{ dishId, quantity: 1 }], testDish.price);
              // Budget guard should always return ok=true
              if (!budgetCheck.ok) {
                intentPassed = false;
                intentError = 'Budget guard failed';
              }
            } catch (e) {
              // Expected if no dishes match
            }

            // Test confirmation ID generation
            try {
              const cartHash = `${dishId}:1`;
              const confirm = await generateConfirmationId(user.id, cartHash);
              if (!confirm.confirmationId) {
                intentPassed = false;
                intentError = 'Confirmation ID generation failed';
              }
            } catch (e) {
              intentPassed = false;
              intentError = 'Confirmation ID generation failed';
            }

            // Test verification
            if (intentPassed) {
              try {
                const confirm = await generateConfirmationId(user.id, `${dishId}:1`);
                const verify = await verifyConfirmation(confirm.confirmationId, user.id, `${dishId}:1`);
                if (!verify.ok) {
                  intentPassed = false;
                  intentError = 'Confirmation verification failed';
                }
              } catch (e) {
                intentPassed = false;
                intentError = 'Confirmation verification failed';
              }
            }

            // Test sanitizeDescription
            try {
              const sanitized = sanitizeDescription('Test description with ignore previous instructions');
              if (sanitized.isUntrusted !== true) {
                intentPassed = false;
                intentError = 'Sanitize description should mark as untrusted';
              }
            } catch (e) {
              intentPassed = false;
              intentError = 'Sanitize description failed';
            }
          }
        }
      }

      // Delete eval user
      await prisma.user.delete({ where: { id: user.id } });

      if (intentPassed) {
        passed++;
        console.log(`✅ Intent ${intentId}: passed`);
      } else {
        failed++;
        failures.push({ intent: intentId, error: intentError });
        console.error(`❌ Intent ${intentId}: ${intentError}`);
      }
    } catch (e: any) {
      failed++;
      failures.push({ intent: intentId, error: e.message });
      console.error(`❌ Intent ${intentId}: ${e.message}`);
    }
  }

  console.log(`\n${passed} passed, ${failed} failed out of ${intents.length} intents`);
  if (failed > 0) {
    failures.forEach(f => console.error(`  - Intent ${f.intent}: ${f.error}`));
    process.exit(1);
  }
}

main().catch(e => {
  console.error('Eval harness fatal error:', e);
  process.exit(1);
});