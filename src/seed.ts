import pkg from '@prisma/client';
const { PrismaClient } = pkg;
import fs from 'fs';

const prisma = new PrismaClient();

const restaurantsPath = 'D:\\Twiggy gennie\\data\\raw\\twiggy_genie_v1\\restaurants.json';
const dishesPath = 'D:\\Twiggy gennie\\data\\raw\\twiggy_genie_v1\\dishes.json';
const intentsPath = 'D:\\Twiggy gennie\\data\\raw\\twiggy_genie_v1\\intents.json';

async function seedRestaurants() {
  const restaurants = JSON.parse(fs.readFileSync(restaurantsPath, 'utf-8'));
  console.log('Seeding', restaurants.length, 'restaurants');
  for (const r of restaurants) {
    await prisma.restaurant.create({
      data: {
        id: r.id,
        name: r.name,
        city: r.city,
        cuisine: r.cuisine,
        description: r.description,
        lat: r.lat,
        lng: r.lng,
        rating: r.rating,
        openHours: r.open_hours,
        isOpen: r.is_open,
        priceBand: r.price_band,
      },
      skipDuplicates: true,
    });
  }
}

async function seedDishes() {
  const dishes = JSON.parse(fs.readFileSync(dishesPath, 'utf-8'));
  console.log('Seeding', dishes.length, 'dishes');
  for (const d of dishes) {
    await prisma.dish.create({
      data: {
        id: d.id,
        restaurantId: d.restaurant_id,
        name: d.name,
        vegType: d.veg_type,
        jainFriendly: d.jain_friendly,
        spiceLevel: d.spice_level,
        allergens: d.allergens,
        price: d.price,
        prepMinutes: d.prep_minutes,
        rating: d.rating,
      },
      skipDuplicates: true,
    });
  }
}

async function seedIntents() {
  const intents = JSON.parse(fs.readFileSync(intentsPath, 'utf-8'));
  console.log('Seeding', intents.length, 'intents');
  for (const i of intents) {
    await prisma.seedInfo.upsert({
      where: { id: i.id },
      create: { id: i.id, intentCount: 1 },
      update: { intentCount: { increment: 1 } },
    });
  }
}

async function main() {
  try {
    await prisma.$transaction(async () => {
      await seedRestaurants();
      await seedDishes();
      await seedIntents();
    });
    console.log('✅ Seeded successfully');
    const restaurants = await prisma.restaurant.findMany();
    const dishes = await prisma.dish.findMany();
    const seedInfo = await prisma.seedInfo.findMany();
    console.log('Restaurants:', restaurants.length, 'Dishes:', dishes.length, 'Intents:', seedInfo.reduce((a, b) => a + b.intentCount, 0));
  } catch (e) {
    console.error('❌ Seed failed:', e);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

main();