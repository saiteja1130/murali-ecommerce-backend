import fs from 'fs';
import path from 'path';
import sharp from 'sharp';

const UPLOADS_ROOT = path.join(process.cwd(), 'uploads');
const DRY_RUN = process.argv.includes('--dry-run');

const FOLDER_PROFILES = {
  hero: { width: 1400, height: 900, quality: 82 },
  products: { width: 1000, height: 1320, quality: 80 },
  categories: { width: 600, height: 600, quality: 80 },
  'main-categories': { width: 600, height: 600, quality: 80 },
  avatars: { width: 400, height: 400, quality: 80 },
};

const DEFAULT_PROFILE = { width: 1200, height: 1200, quality: 80 };
const SUPPORTED_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp']);

const formatBytes = (bytes) => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
};

const getProfileForPath = (filePath) => {
  const relative = path.relative(UPLOADS_ROOT, filePath);
  const topFolder = relative.split(path.sep)[0];
  return FOLDER_PROFILES[topFolder] || DEFAULT_PROFILE;
};

const collectImageFiles = (dir) => {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  let results = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results = results.concat(collectImageFiles(fullPath));
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (SUPPORTED_EXTENSIONS.has(ext)) {
        results.push(fullPath);
      }
    }
  }
  return results;
};

const compressInPlace = async (filePath) => {
  const ext = path.extname(filePath).toLowerCase();
  const profile = getProfileForPath(filePath);
  const originalBuffer = await fs.promises.readFile(filePath);
  const originalSize = originalBuffer.length;

  let pipeline = sharp(originalBuffer)
    .rotate()
    .resize({
      width: profile.width,
      height: profile.height,
      fit: 'inside',
      withoutEnlargement: true,
    });

  if (ext === '.jpg' || ext === '.jpeg') {
    pipeline = pipeline.jpeg({ quality: profile.quality, mozjpeg: true, progressive: true });
  } else if (ext === '.png') {
    pipeline = pipeline.png({ compressionLevel: 9, palette: true, quality: profile.quality });
  } else if (ext === '.webp') {
    pipeline = pipeline.webp({ quality: profile.quality });
  }

  const compressedBuffer = await pipeline.toBuffer();

  if (compressedBuffer.length >= originalSize) {
    return { status: 'skipped', originalSize, newSize: originalSize };
  }

  if (!DRY_RUN) {
    await fs.promises.writeFile(filePath, compressedBuffer);
  }

  return { status: 'compressed', originalSize, newSize: compressedBuffer.length };
};

const run = async () => {
  console.log(`\nScanning uploads directory: ${UPLOADS_ROOT}`);
  if (DRY_RUN) {
    console.log('Mode: DRY RUN (no files will be modified)\n');
  }

  const files = collectImageFiles(UPLOADS_ROOT);
  if (files.length === 0) {
    console.log('No supported images found.');
    return;
  }

  let compressedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  let totalOriginal = 0;
  let totalNew = 0;

  for (const filePath of files) {
    const relPath = path.relative(UPLOADS_ROOT, filePath);
    try {
      const result = await compressInPlace(filePath);
      totalOriginal += result.originalSize;
      totalNew += result.newSize;

      if (result.status === 'compressed') {
        compressedCount++;
        const savedPct = (((result.originalSize - result.newSize) / result.originalSize) * 100).toFixed(1);
        console.log(
          `[COMPRESSED] ${relPath}: ${formatBytes(result.originalSize)} -> ${formatBytes(result.newSize)} (-${savedPct}%)`
        );
      } else {
        skippedCount++;
      }
    } catch (err) {
      failedCount++;
      console.error(`[FAILED] ${relPath}: ${err.message}`);
    }
  }

  const totalSaved = totalOriginal - totalNew;
  const totalPct = totalOriginal > 0 ? ((totalSaved / totalOriginal) * 100).toFixed(1) : '0.0';

  console.log('\n--- Summary ---');
  console.log(`Scanned:    ${files.length}`);
  console.log(`Compressed: ${compressedCount}`);
  console.log(`Skipped:    ${skippedCount} (already optimal)`);
  console.log(`Failed:     ${failedCount}`);
  console.log(`Before:     ${formatBytes(totalOriginal)}`);
  console.log(`After:      ${formatBytes(totalNew)}`);
  console.log(`Saved:      ${formatBytes(totalSaved)} (-${totalPct}%)\n`);
};

run().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
