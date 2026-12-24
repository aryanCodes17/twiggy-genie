import { PrismaClient } from '@prisma/client';
import fs from 'fs';

const prisma = new PrismaClient();

const restaurantsPath = 'D:\\Twiggy gennie\\data\\raw\\twiggy_genie_v1\\restaurants.json';
const dishesPath = 'D:\\Twiggy gennie\\data\\raw\\twiggy_genie_v1\\dishes.json';
const intentsPath = 'D:\\Twiggy gennie\\data\\raw\\twiggy_genie_v1\\intents.json';

// Use raw SQLite to bypass Prisma model validation
const { execSync } = require('child_process');
const sqlite3 = require('better-sqlite3');
const db = new sqlite3('dev.db');

// Read schemas from existing Prisma client to understand tables
// Just insert directly

// Clear existing data
db.exec('DELETE FROM SeedInfo; DELETE FROM Confirmation; DELETE FROM Order; DELETE FROM OrderItem; DELETE FROM CartItem; DELETE FROM Dish; DELETE FROM Restaurant; DELETE FROM User;');

// Seed restaurants
const restaurants = JSON.parse(fs.readFileSync(restaurantsPath, 'utf-8'));
const restaurantStmt = db.prepare('INSERT INTO Restaurant (id, name, city, cuisine, description, lat, lng, rating, openHours, isOpen, priceBand) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');

for (const r of restaurants) {
  restaurantStmt.run(r.id, r.name, r.city, r.cuisine, r.description, r.lat, r.lng, r.rating, r.open_hours, r.is_open ? 1 : 0, r.price_band);
}
console.log('Seeded', restaurants.length, 'restaurants');
restaurantStmt.finalize();

// Seed dishes
const dishes = JSON.parse(fs.readFileSync(dishesPath, 'utf-8'));
const dishStmt = db.prepare('INSERT INTO Dish (id, restaurantId, name, vegType, jainFriendly, spiceLevel, allergens, price, prepMinutes, rating) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');

for (const d of dishes) {
  const allergensJson = JSON.stringify(d.allergens);
  dishStmt.run(d.id, d.restaurant_id, d.name, d.veg_type, d.jain_friendly ? 1 : 0, d.spice_level, allergensJson, d.price, d.prep_minutes, d.rating);
}
console.log('Seeded', dishes.length, 'dishes');
dishStmt.finalize();

// Seed intents to SeedInfo table
const intents = JSON.parse(fs.readFileSync(intentsPath, 'utf-8'));
const seedStmt = db.prepare('INSERT INTO SeedInfo (id, intentCount) VALUES (?, 1) ON CONFLICT(id) DO UPDATE SET intentCount = intentCount + 1');
for (const i of intents) {
  seedStmt.run(i.id);
}
console.log('Seeded', intents.length, 'intents');
seedStmt.finalize();

// Seed a default user
db.exec(`
  INSERT INTO User (id, email, password, name, city, diet, allergens, defaultBudget, lat, lng, address) VALUES
    ('default_user', 'default@example.com', 'hashed', 'Default User', 'Bengaluru', 'veg', '[]', 2000, 13.04221, 77.61355, 'Default Address');
`);

console.log('✅ Seeded successfully!');
console.log('Restaurants:', restaurants.length, 'Dishes:', dishes.length, 'Intents:', intents.length);

db.close();