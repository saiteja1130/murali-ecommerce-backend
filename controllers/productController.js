import Product from '../models/Product.js';
import Category from '../models/Category.js';
import MainCategory from '../models/MainCategory.js';
import fs from 'fs';
import path from 'path';
import { toFullImageUrl, toLocalFilePath } from '../utils/urlHelper.js';

/**
 * Builds the colorImages array by merging:
 * - existingColorImages: [{color, colorHex, images:[urls]}] already stored
 * - colorImagesBody:     [{color, colorHex, images:[urls]}] sent as JSON in body (kept URLs)
 * - colorImagesMeta:     [{fileIndex, color, colorHex}] mapping new uploaded files to colors
 * - uploadedUrls:        full URLs of newly uploaded files in upload order
 */
const buildColorImages = (existingColorImages = [], colorImagesBody = [], colorImagesMeta = [], uploadedUrls = [], req) => {
  // Start from body-supplied color groups (existing URLs already resolved)
  const colorMap = new Map();

  // Seed from existing saved entries so we don't lose unreferenced color groups
  existingColorImages.forEach((ci) => {
    const key = (ci.color || '').toLowerCase();
    if (key) {
      colorMap.set(key, {
        color: ci.color,
        colorHex: ci.colorHex || '#1A1A1A',
        images: (ci.images || []).map((img) => toFullImageUrl(req, img, 'products')),
      });
    }
  });

  // Overwrite / merge with body-supplied URL groups
  colorImagesBody.forEach((ci) => {
    const key = (ci.color || '').toLowerCase();
    if (!key) return;
    const resolved = (ci.images || []).map((img) => toFullImageUrl(req, img, 'products'));
    colorMap.set(key, {
      color: ci.color,
      colorHex: ci.colorHex || '#1A1A1A',
      images: resolved,
    });
  });

  // Attach newly uploaded files to their color groups via meta
  colorImagesMeta.forEach(({ fileIndex, color, colorHex }) => {
    const key = (color || '').toLowerCase();
    if (!key || fileIndex == null || !uploadedUrls[fileIndex]) return;
    if (!colorMap.has(key)) {
      colorMap.set(key, { color, colorHex: colorHex || '#1A1A1A', images: [] });
    }
    colorMap.get(key).images.push(uploadedUrls[fileIndex]);
  });

  return Array.from(colorMap.values());
};

// Helper to delete an image file from disk
const deleteProductImageFile = (imageUrl) => {
  if (!imageUrl) return;
  const localPath = toLocalFilePath(imageUrl, 'products');
  if (localPath && fs.existsSync(localPath)) {
    try {
      fs.unlinkSync(localPath);
    } catch (e) {
      console.error('Error cleaning up product image file:', e);
    }
  }
};

export const getProducts = async (req, res) => {
  try {
    const hasExplicitPage = req.query.page !== undefined && req.query.page !== null && req.query.page.toString().trim() !== '';
    const parsedPage = parseInt(req.query.page, 10);
    const page = !isNaN(parsedPage) && parsedPage > 0 ? parsedPage : 1;

    const parsedLimit = parseInt(req.query.limit, 10);
    const limit = !isNaN(parsedLimit) && parsedLimit > 0 ? parsedLimit : 12;

    // Backward-compatible handling:
    // Mobile application requests /api/products?limit=100 without page to load all catalog products.
    // When limit=100 is supplied without an explicit page parameter, return all matching products.
    const fetchAll = parsedLimit === 100 && !hasExplicitPage;
    const skip = fetchAll ? 0 : (page - 1) * limit;

    const {
      search,
      mainCategory,
      category,
      categories,
      minPrice,
      maxPrice,
      color,
      colors,
      size,
      sizes,
      stockStatus,
      inStockOnly,
      sort,
      includeArchived,
    } = req.query;

    const query = {};

    // Soft delete filter
    if (includeArchived !== 'true') {
      query.isDeleted = { $ne: true };
    }

    // Main Category filter
    if (mainCategory && mainCategory !== 'all' && mainCategory !== 'All') {
      if (mainCategory.match(/^[0-9a-fA-F]{24}$/)) {
        query.mainCategory = mainCategory;
      } else {
        const foundMain = await MainCategory.findOne({ slug: mainCategory.toLowerCase() });
        if (foundMain) {
          query.mainCategory = foundMain._id;
        }
      }
    }

    // Search filter across name, SKU, description
    if (search) {
      query.$or = [
        { name: { $regex: search, $options: 'i' } },
        { sku: { $regex: search, $options: 'i' } },
        { description: { $regex: search, $options: 'i' } },
      ];
    }

    // Category filter (supports ID, single slug, comma-separated list, or array)
    const targetCategory = category || categories;
    if (targetCategory && targetCategory !== 'all' && targetCategory !== 'All') {
      const catList = Array.isArray(targetCategory)
        ? targetCategory
        : targetCategory.split(',').map((c) => c.trim()).filter(Boolean);

      const objectIds = [];
      const slugs = [];

      for (const item of catList) {
        if (item.match(/^[0-9a-fA-F]{24}$/)) {
          objectIds.push(item);
        } else {
          slugs.push(item);
        }
      }

      if (slugs.length > 0) {
        const matchedCategories = await Category.find({
          $or: [
            { slug: { $in: slugs.map((s) => new RegExp(`^${s}$`, 'i')) } },
            { name: { $in: slugs.map((s) => new RegExp(`^${s}$`, 'i')) } },
          ],
        });
        matchedCategories.forEach((cat) => objectIds.push(cat._id));
      }

      if (objectIds.length > 0) {
        query.category = { $in: objectIds };
      }
    }

    // Price range filtering (minPrice & maxPrice)
    if (minPrice !== undefined || maxPrice !== undefined) {
      query.price = {};
      if (minPrice !== undefined && minPrice !== '') {
        query.price.$gte = Number(minPrice);
      }
      if (maxPrice !== undefined && maxPrice !== '') {
        query.price.$lte = Number(maxPrice);
      }
    }

    // Color filtering (checks variants.color or colors)
    const targetColors = color || colors;
    if (targetColors && targetColors !== 'all') {
      const colorList = Array.isArray(targetColors)
        ? targetColors
        : targetColors.split(',').map((c) => c.trim()).filter(Boolean);

      if (colorList.length > 0) {
        const colorRegexes = colorList.map((c) => new RegExp(`^${c}$`, 'i'));
        query.$and = query.$and || [];
        query.$and.push({
          $or: [
            { 'variants.color': { $in: colorRegexes } },
            { 'colors.name': { $in: colorRegexes } },
            { colors: { $in: colorRegexes } }
          ]
        });
      }
    }

    // Size filtering (checks variants.size or product-level sizes array)
    const targetSizes = size || sizes;
    if (targetSizes && targetSizes !== 'all') {
      const sizeList = Array.isArray(targetSizes)
        ? targetSizes
        : targetSizes.split(',').map((s) => s.trim()).filter(Boolean);

      if (sizeList.length > 0) {
        const sizeRegexes = sizeList.map((s) => new RegExp(`^${s}$`, 'i'));
        query.$and = query.$and || [];
        query.$and.push({
          $or: [
            { 'variants.size': { $in: sizeRegexes } },
            { sizes: { $in: sizeRegexes } }
          ]
        });
      }
    }

    // Stock availability filter
    if (inStockOnly === 'true' || stockStatus === 'in_stock') {
      query.isStockAvailable = true;
    } else if (stockStatus === 'out_of_stock') {
      query.isStockAvailable = false;
    }

    // Sort order mapping
    let sortObj = { createdAt: -1 };
    if (sort === 'price_asc') sortObj = { price: 1 };
    else if (sort === 'price_desc') sortObj = { price: -1 };
    else if (sort === 'name_asc') sortObj = { name: 1 };
    else if (sort === 'name_desc') sortObj = { name: -1 };
    else if (sort === 'oldest') sortObj = { createdAt: 1 };
    else if (sort === 'newest') sortObj = { createdAt: -1 };

    const total = await Product.countDocuments(query);
    let productsQuery = Product.find(query)
      .populate('category', 'name slug image description mainCategory')
      .populate('mainCategory', 'name slug image')
      .sort(sortObj);

    if (!fetchAll) {
      productsQuery = productsQuery
        .skip(skip)
        .limit(limit);
    }

    const products = await productsQuery;

    res.status(200).json({
      status: true,
      count: products.length,
      total,
      page: fetchAll ? 1 : page,
      totalPages: fetchAll ? 1 : (Math.ceil(total / limit) || 1),
      data: products,
    });
  } catch (error) {
    console.error('Error fetching products:', error);
    res.status(500).json({ status: false, message: 'Server Error: Failed to fetch products' });
  }
};

export const getProductFacets = async (req, res) => {
  try {
    const categories = await Category.find({}).sort({ order: 1 });
    const products = await Product.find({ isDeleted: { $ne: true } }).select('category price variants isStockAvailable');

    let minPrice = 0;
    let maxPrice = 1000;
    const colorsMap = new Map();
    const sizesSet = new Set();
    const categoryCountMap = {};

    categories.forEach((cat) => {
      categoryCountMap[cat._id.toString()] = 0;
    });

    if (products.length > 0) {
      minPrice = Math.min(...products.map((p) => p.price || 0));
      maxPrice = Math.max(...products.map((p) => p.price || 0));

      products.forEach((prod) => {
        const catId = prod.category?.toString();
        if (catId && categoryCountMap[catId] !== undefined) {
          categoryCountMap[catId]++;
        }

        if (Array.isArray(prod.variants)) {
          prod.variants.forEach((v) => {
            if (v.color) {
              const name = v.color.trim();
              const hex = v.colorHex || '#1A1A1A';
              if (!colorsMap.has(name.toLowerCase())) {
                colorsMap.set(name.toLowerCase(), { name, hex });
              }
            }
            if (v.size) {
              sizesSet.add(v.size.trim());
            }
          });
        }

        if (Array.isArray(prod.sizes)) {
          prod.sizes.forEach((s) => {
            if (s && typeof s === 'string') sizesSet.add(s.trim());
          });
        }

        if (Array.isArray(prod.colors)) {
          prod.colors.forEach((c) => {
            if (typeof c === 'string' && c.trim()) {
              if (!colorsMap.has(c.toLowerCase())) {
                colorsMap.set(c.toLowerCase(), { name: c.trim(), hex: '#1A1A1A' });
              }
            } else if (c && c.name) {
              if (!colorsMap.has(c.name.toLowerCase())) {
                colorsMap.set(c.name.toLowerCase(), { name: c.name.trim(), hex: c.hex || '#1A1A1A' });
              }
            }
          });
        }
      });
    }

    const categoriesWithCount = categories.map((cat) => ({
      id: cat._id,
      name: cat.name,
      slug: cat.slug,
      image: cat.image,
      itemCount: categoryCountMap[cat._id.toString()] || 0,
    }));

    res.status(200).json({
      status: true,
      data: {
        totalProducts: products.length,
        priceRange: {
          min: Math.floor(minPrice),
          max: Math.ceil(maxPrice) || 1000,
        },
        colors: Array.from(colorsMap.values()),
        sizes: Array.from(sizesSet),
        categories: categoriesWithCount,
      },
    });
  } catch (error) {
    console.error('Error fetching product facets:', error);
    res.status(500).json({ status: false, message: 'Server Error: Failed to fetch facets' });
  }
};

export const getProductById = async (req, res) => {
  try {
    const { id } = req.params;
    let product;

    if (id.match(/^[0-9a-fA-F]{24}$/)) {
      product = await Product.findById(id)
        .populate('category', 'name slug mainCategory')
        .populate('mainCategory', 'name slug image');
    } else {
      product = await Product.findOne({ slug: id })
        .populate('category', 'name slug mainCategory')
        .populate('mainCategory', 'name slug image');
    }

    if (!product || (product.isDeleted && req.query.includeArchived !== 'true')) {
      return res.status(404).json({ status: false, message: 'Product not found' });
    }

    res.status(200).json({
      status: true,
      data: product,
    });
  } catch (error) {
    console.error('Error fetching product by ID:', error);
    res.status(500).json({ status: false, message: 'Server Error: Failed to fetch product' });
  }
};

export const createProduct = async (req, res) => {
  try {
    const {
      name,
      slug,
      sku,
      category,
      price,
      originalPrice,
      description,
      isStockAvailable,
      variants,
      composition,
      sustainability,
      careInstructions,
      dimensions,
    } = req.body;

    // Process uploaded image files from Multer
    let uploadedImages = [];
    if (req.files && Array.isArray(req.files) && req.files.length > 0) {
      uploadedImages = req.files.map(
        (file) => toFullImageUrl(req, file.filename, 'products')
      );
    }

    // If image URLs were also passed in body (e.g. from existing image text or array)
    let finalImages = [...uploadedImages];
    if (req.body.images) {
      try {
        const extraImages = typeof req.body.images === 'string' ? JSON.parse(req.body.images) : req.body.images;
        if (Array.isArray(extraImages)) {
          finalImages = [...finalImages, ...extraImages.map((img) => toFullImageUrl(req, img, 'products'))];
        }
      } catch (e) {
        if (typeof req.body.images === 'string') {
          finalImages.push(toFullImageUrl(req, req.body.images, 'products'));
        }
      }
    }

    // Parse colorImages (existing URL groups) and colorImagesMeta (file-to-color mapping)
    let colorImagesBody = [];
    if (req.body.colorImages) {
      try {
        colorImagesBody = typeof req.body.colorImages === 'string'
          ? JSON.parse(req.body.colorImages)
          : req.body.colorImages;
        if (!Array.isArray(colorImagesBody)) colorImagesBody = [];
      } catch (e) { colorImagesBody = []; }
    }

    let colorImagesMeta = [];
    if (req.body.colorImagesMeta) {
      try {
        colorImagesMeta = typeof req.body.colorImagesMeta === 'string'
          ? JSON.parse(req.body.colorImagesMeta)
          : req.body.colorImagesMeta;
        if (!Array.isArray(colorImagesMeta)) colorImagesMeta = [];
      } catch (e) { colorImagesMeta = []; }
    }

    const builtColorImages = buildColorImages([], colorImagesBody, colorImagesMeta, uploadedImages, req);

    // Parse variants if passed as stringified JSON
    let parsedVariants = [];
    if (variants) {
      parsedVariants = typeof variants === 'string' ? JSON.parse(variants) : variants;
    }

    const generatedSlug = slug || name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

    // Derive mainCategory from category if not explicitly provided
    let derivedMainCat = req.body.mainCategory || null;
    if (!derivedMainCat && category) {
      const catDoc = await Category.findById(category);
      if (catDoc && catDoc.mainCategory) {
        derivedMainCat = catDoc.mainCategory;
      }
    }

    const product = await Product.create({
      name,
      slug: generatedSlug,
      sku: (sku || `SKU-${Date.now().toString().slice(-6)}`).toUpperCase(),
      category,
      mainCategory: derivedMainCat,
      price: Number(price),
      originalPrice: originalPrice ? Number(originalPrice) : null,
      description: description || '',
      images: finalImages,
      colorImages: builtColorImages,
      isStockAvailable: isStockAvailable === 'true' || isStockAvailable === true,
      sizes: req.body.sizes ? (typeof req.body.sizes === 'string' ? JSON.parse(req.body.sizes) : req.body.sizes) : [],
      colors: req.body.colors ? (typeof req.body.colors === 'string' ? JSON.parse(req.body.colors) : req.body.colors) : [],
      variants: parsedVariants,
      composition: composition || '',
      sustainability: sustainability || '',
      careInstructions: careInstructions || '',
      dimensions: dimensions || '',
    });

    const populatedProduct = await Product.findById(product._id)
      .populate('category', 'name slug mainCategory')
      .populate('mainCategory', 'name slug image');

    res.status(201).json({
      status: true,
      data: populatedProduct,
    });
  } catch (error) {
    console.error('Error creating product:', error);
    if (error.code === 11000) {
      return res.status(400).json({ status: false, message: 'A product with this Slug or SKU already exists' });
    }
    res.status(500).json({ status: false, message: error.message || 'Server Error: Failed to create product' });
  }
};

export const updateProduct = async (req, res) => {
  try {
    const product = await Product.findById(req.params.id);
    if (!product) {
      return res.status(404).json({ status: false, message: 'Product not found' });
    }

    const {
      name,
      slug,
      sku,
      category,
      price,
      originalPrice,
      description,
      isStockAvailable,
      variants,
      existingImages,
      composition,
      sustainability,
      careInstructions,
      dimensions,
    } = req.body;

    const updateData = {};
    if (name !== undefined) updateData.name = name;
    if (category !== undefined) {
      updateData.category = category;
      if (req.body.mainCategory === undefined) {
        const catDoc = await Category.findById(category);
        if (catDoc && catDoc.mainCategory) {
          updateData.mainCategory = catDoc.mainCategory;
        }
      }
    }
    if (req.body.mainCategory !== undefined) {
      updateData.mainCategory = req.body.mainCategory;
    }
    if (price !== undefined) updateData.price = Number(price);
    if (originalPrice !== undefined) updateData.originalPrice = originalPrice ? Number(originalPrice) : null;
    if (description !== undefined) updateData.description = description;
    if (isStockAvailable !== undefined) {
      updateData.isStockAvailable = isStockAvailable === 'true' || isStockAvailable === true;
    }
    if (req.body.sizes !== undefined) {
      updateData.sizes = typeof req.body.sizes === 'string' ? JSON.parse(req.body.sizes) : req.body.sizes;
    }
    if (req.body.colors !== undefined) {
      updateData.colors = typeof req.body.colors === 'string' ? JSON.parse(req.body.colors) : req.body.colors;
    }
    if (composition !== undefined) updateData.composition = composition;
    if (sustainability !== undefined) updateData.sustainability = sustainability;
    if (careInstructions !== undefined) updateData.careInstructions = careInstructions;
    if (dimensions !== undefined) updateData.dimensions = dimensions;

    if (variants !== undefined) {
      updateData.variants = typeof variants === 'string' ? JSON.parse(variants) : variants;
    }

    // Handle image updates: existing images kept + newly uploaded files
    let retainedImages = [];
    if (existingImages) {
      try {
        retainedImages = typeof existingImages === 'string' ? JSON.parse(existingImages) : existingImages;
      } catch (e) {
        retainedImages = Array.isArray(existingImages) ? existingImages : [existingImages];
      }
    } else if (req.body.images) {
      try {
        retainedImages = typeof req.body.images === 'string' ? JSON.parse(req.body.images) : req.body.images;
      } catch (e) {
        retainedImages = Array.isArray(req.body.images) ? req.body.images : [req.body.images];
      }
    } else {
      retainedImages = product.images || [];
    }

    let newImages = [];
    if (req.files && Array.isArray(req.files) && req.files.length > 0) {
      newImages = req.files.map(
        (file) => toFullImageUrl(req, file.filename, 'products')
      );
    }

    // Normalize retained images to full URLs
    const normalizedRetained = (retainedImages || []).map((img) => toFullImageUrl(req, img, 'products'));

    // If new files were uploaded or existing images list was modified, clean up removed images from disk
    const combinedImages = [...normalizedRetained, ...newImages];
    const removedImages = product.images.filter((oldImg) => !combinedImages.includes(oldImg));
    removedImages.forEach((img) => deleteProductImageFile(img));

    updateData.images = combinedImages;

    // Handle colorImages update: merge existing, body-supplied URL groups, and new file mappings
    let colorImagesBody = [];
    if (req.body.colorImages) {
      try {
        colorImagesBody = typeof req.body.colorImages === 'string'
          ? JSON.parse(req.body.colorImages)
          : req.body.colorImages;
        if (!Array.isArray(colorImagesBody)) colorImagesBody = [];
      } catch (e) { colorImagesBody = []; }
    }

    let colorImagesMeta = [];
    if (req.body.colorImagesMeta) {
      try {
        colorImagesMeta = typeof req.body.colorImagesMeta === 'string'
          ? JSON.parse(req.body.colorImagesMeta)
          : req.body.colorImagesMeta;
        if (!Array.isArray(colorImagesMeta)) colorImagesMeta = [];
      } catch (e) { colorImagesMeta = []; }
    }

    // Only update colorImages if the client sent explicit data; otherwise preserve existing
    if (req.body.colorImages !== undefined || req.body.colorImagesMeta !== undefined) {
      updateData.colorImages = buildColorImages(
        product.colorImages || [],
        colorImagesBody,
        colorImagesMeta,
        newImages,
        req
      );
    }

    const updatedProduct = await Product.findByIdAndUpdate(req.params.id, updateData, {
      new: true,
      runValidators: true,
    })
      .populate('category', 'name slug mainCategory')
      .populate('mainCategory', 'name slug image');

    res.status(200).json({
      status: true,
      data: updatedProduct,
    });
  } catch (error) {
    console.error('Error updating product:', error);
    if (error.code === 11000) {
      return res.status(400).json({ status: false, message: 'A product with this Slug or SKU already exists' });
    }
    res.status(500).json({ status: false, message: error.message || 'Server Error: Failed to update product' });
  }
};

export const toggleStockAvailability = async (req, res) => {
  try {
    const product = await Product.findById(req.params.id);
    if (!product) {
      return res.status(404).json({ status: false, message: 'Product not found' });
    }

    const nextState = req.body.isStockAvailable !== undefined 
      ? (req.body.isStockAvailable === 'true' || req.body.isStockAvailable === true)
      : !product.isStockAvailable;

    product.isStockAvailable = nextState;
    await product.save();

    res.status(200).json({
      status: true,
      data: product,
      message: `Stock availability set to ${nextState ? 'Enabled (In Stock)' : 'Disabled (Out of Stock)'}`,
    });
  } catch (error) {
    console.error('Error toggling stock availability:', error);
    res.status(500).json({ status: false, message: 'Server Error' });
  }
};

export const softDeleteProduct = async (req, res) => {
  try {
    const product = await Product.findById(req.params.id);
    if (!product) {
      return res.status(404).json({ status: false, message: 'Product not found' });
    }

    product.isDeleted = true;
    product.isStockAvailable = false;
    product.deletedAt = new Date();
    await product.save();

    res.status(200).json({
      status: true,
      message: 'Product safely archived (Soft Deleted). Order history and analytics preserved.',
    });
  } catch (error) {
    console.error('Error soft-deleting product:', error);
    res.status(500).json({ status: false, message: 'Server Error' });
  }
};

export const restoreProduct = async (req, res) => {
  try {
    const product = await Product.findById(req.params.id);
    if (!product) {
      return res.status(404).json({ status: false, message: 'Product not found' });
    }

    product.isDeleted = false;
    product.deletedAt = null;
    await product.save();

    res.status(200).json({
      status: true,
      data: product,
      message: 'Product successfully restored to active catalog.',
    });
  } catch (error) {
    console.error('Error restoring product:', error);
    res.status(500).json({ status: false, message: 'Server Error' });
  }
};
