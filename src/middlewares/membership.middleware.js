const asyncHandler = require("../utils/asyncHandler");
const membershipService = require("../services/membership.service");

function requireMembershipFeature(feature) {
  return asyncHandler(async (req, res, next) => {
    await membershipService.assertFeature(req.user, feature);
    next();
  });
}

module.exports = { requireMembershipFeature };
