const packageRepository = require("../repositories/package.repository");
const adminRepository = require("../repositories/admin.repository");
const ApiError = require("../utils/ApiError");
const prisma = require("../database/prismaClient");

function toDto(pkg) {
  const price = Number(pkg.price);
  const originalPrice = Number(pkg.originalPrice);
  return {
    id: pkg.id,
    name: pkg.name,
    tagline: pkg.tagline,
    description: pkg.description,
    durationMonths: pkg.durationMonths,
    durationDays: pkg.durationDays,
    sessionCount: pkg.sessionCount,
    price,
    originalPrice,
    pricePerMonth: Math.round(price / pkg.durationMonths),
    discountPercent: originalPrice > price ? Math.round(((originalPrice - price) / originalPrice) * 100) : 0,
    currency: pkg.currency,
    features: pkg.features,
    badge: pkg.badge,
    color: pkg.color,
    isActive: pkg.isActive,
    archivedAt: pkg.archivedAt,
    trialDays: pkg.trialDays,
    access: pkg.access,
    sortOrder: pkg.sortOrder
  };
}

async function listActive() {
  return (await packageRepository.listActive()).map(toDto);
}

async function listAll() {
  return (await packageRepository.listAll()).map(toDto);
}

function validatePricing(pkg) {
  if (Number(pkg.price) > Number(pkg.originalPrice)) {
    throw ApiError.badRequest("Offer price must be at or below the base price");
  }
}

async function create(adminId, data) {
  validatePricing(data);
  return prisma.$transaction(async (db) => {
    const pkg = await packageRepository.create(data, db);
    await adminRepository.createAuditLog(adminId, "CREATE_PACKAGE", "PACKAGE", pkg.id, data, db);
    return toDto(pkg);
  });
}

async function update(adminId, id, data) {
  return prisma.$transaction(async (db) => {
    const existing = await packageRepository.findById(id, db);
    if (!existing) throw ApiError.notFound("Package not found");
    if (existing.archivedAt) throw ApiError.conflict("Archived packages cannot be edited");
    validatePricing({ ...existing, ...data });
    const pkg = await packageRepository.update(id, data, db);
    await adminRepository.createAuditLog(adminId, "UPDATE_PACKAGE", "PACKAGE", id, data, db);
    return toDto(pkg);
  }, { isolationLevel: "Serializable" });
}

async function remove(adminId, id) {
  return prisma.$transaction(async (db) => {
    const existing = await packageRepository.findById(id, db);
    if (!existing) throw ApiError.notFound("Package not found");
    if (existing.archivedAt) return;
    await packageRepository.update(id, { isActive: false, archivedAt: new Date() }, db);
    await adminRepository.createAuditLog(adminId, "DELETE_PACKAGE", "PACKAGE", id, { name: existing.name, archived: true }, db);
  }, { isolationLevel: "Serializable" });
}

module.exports = { listActive, listAll, create, update, remove };
