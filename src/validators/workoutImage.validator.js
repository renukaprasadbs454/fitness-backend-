const { z } = require("zod");
const { normalizeImageUrl } = require("../services/workoutImage.service");

function workoutImageUrl(options) {
  return z.string().trim().max(2048).transform((value, ctx) => {
    const imageUrl = normalizeImageUrl(value, options);
    if (imageUrl) return imageUrl;
    ctx.addIssue({ code: "custom", message: "Upload an image or enter a valid HTTP(S) image URL" });
    return z.NEVER;
  });
}

module.exports = { workoutImageUrl };
