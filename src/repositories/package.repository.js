const prisma = require("../database/prismaClient");

const ORDER = [{ sortOrder: "asc" }, { createdAt: "asc" }];

const packageRepository = {
  listActive: () => prisma.package.findMany({ where: { isActive: true, archivedAt: null }, orderBy: ORDER }),
  listAll: () => prisma.package.findMany({ orderBy: ORDER }),
  findById: (id, db = prisma) => db.package.findUnique({ where: { id } }),
  create: (data, db = prisma) => db.package.create({ data }),
  update: (id, data, db = prisma) => db.package.update({ where: { id }, data }),

  createPayment: (data, db = prisma) => db.payment.create({ data }),

  // The user's still-open checkout for this package, if they started one recently.
  findRecentPendingPayment: (userId, packageId, method, since, db = prisma) =>
    db.payment.findFirst({
      where: { userId, referenceId: packageId, method, purpose: "SUBSCRIPTION", status: "PENDING", createdAt: { gte: since } },
      orderBy: { createdAt: "desc" }
    })
};

module.exports = packageRepository;
