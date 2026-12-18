const prisma = require("../database/prismaClient");

const ORDER = [{ sortOrder: "asc" }, { createdAt: "asc" }];

const packageRepository = {
  listActive: () => prisma.package.findMany({ where: { isActive: true, archivedAt: null }, orderBy: ORDER }),
  listAll: () => prisma.package.findMany({ orderBy: ORDER }),
  findById: (id, db = prisma) => db.package.findUnique({ where: { id } }),
  create: (data, db = prisma) => db.package.create({ data }),
  update: (id, data, db = prisma) => db.package.update({ where: { id }, data })
};

module.exports = packageRepository;
