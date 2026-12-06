import multer from 'multer';
import path from 'path';
import fs from 'fs';
import sharp from 'sharp';

const ensureDirectoryExists = (dirPath) => {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
};

const FOLDER_IMAGE_PROFILES = {
  hero: { width: 1400, height: 900, quality: 82 },
  products: { width: 1000, height: 1320, quality: 80 },
  categories: { width: 600, height: 600, quality: 80 },
  'main-categories': { width: 600, height: 600, quality: 80 },
  avatars: { width: 400, height: 400, quality: 80 },
};

const optimizeAndSaveFile = async (file, uploadDir, folderName) => {
  if (!file || !file.buffer) return file;

  const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
  const profile = FOLDER_IMAGE_PROFILES[folderName] || { width: 1000, height: 1000, quality: 80 };
  const isGif = file.mimetype === 'image/gif' || path.extname(file.originalname).toLowerCase() === '.gif';

  if (isGif) {
    const filename = `${file.fieldname}-${uniqueSuffix}.gif`;
    const outputPath = path.join(uploadDir, filename);
    await fs.promises.writeFile(outputPath, file.buffer);
    file.filename = filename;
    file.path = outputPath;
    file.destination = uploadDir;
    return file;
  }

  const filename = `${file.fieldname}-${uniqueSuffix}.webp`;
  const outputPath = path.join(uploadDir, filename);

  try {
    const info = await sharp(file.buffer)
      .rotate()
      .resize({
        width: profile.width,
        height: profile.height,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: profile.quality })
      .toFile(outputPath);

    file.filename = filename;
    file.path = outputPath;
    file.destination = uploadDir;
    file.mimetype = 'image/webp';
    file.size = info.size;
  } catch (err) {
    // Fallback to raw write if sharp cannot process a specific image format
    const ext = path.extname(file.originalname) || '.jpg';
    const fallbackName = `${file.fieldname}-${uniqueSuffix}${ext}`;
    const fallbackPath = path.join(uploadDir, fallbackName);
    await fs.promises.writeFile(fallbackPath, file.buffer);
    file.filename = fallbackName;
    file.path = fallbackPath;
    file.destination = uploadDir;
  }

  return file;
};

const createUploadMiddleware = (folderName) => {
  const uploadDir = path.join(process.cwd(), 'uploads', folderName);
  ensureDirectoryExists(uploadDir);

  const storage = multer.memoryStorage();

  const fileFilter = (req, file, cb) => {
    const allowedTypes = /jpeg|jpg|png|webp|gif/;
    const extname = allowedTypes.test(path.extname(file.originalname).toLowerCase());
    const mimetype = allowedTypes.test(file.mimetype);

    if (extname && mimetype) {
      return cb(null, true);
    } else {
      cb(new Error('Images only (jpeg, jpg, png, webp, gif) are allowed'));
    }
  };

  const upload = multer({
    storage,
    fileFilter,
    limits: { fileSize: 15 * 1024 * 1024 }, // 15 MB raw upload limit before compression
  });

  const wrapMiddleware = (multerMiddleware) => (req, res, next) => {
    multerMiddleware(req, res, async (err) => {
      if (err) return next(err);
      try {
        if (req.file) {
          await optimizeAndSaveFile(req.file, uploadDir, folderName);
        }
        if (Array.isArray(req.files) && req.files.length > 0) {
          await Promise.all(
            req.files.map((file) => optimizeAndSaveFile(file, uploadDir, folderName))
          );
        }
        next();
      } catch (processErr) {
        next(processErr);
      }
    });
  };

  return {
    single: (fieldName) => wrapMiddleware(upload.single(fieldName)),
    array: (fieldName, maxCount) => wrapMiddleware(upload.array(fieldName, maxCount)),
  };
};

export const uploadMainCategoryImages = createUploadMiddleware('main-categories');
export const uploadCategoryImages = createUploadMiddleware('categories');
export const uploadProductImages = createUploadMiddleware('products');
export const uploadUserAvatars = createUploadMiddleware('avatars');
export const uploadHeroImages = createUploadMiddleware('hero');
