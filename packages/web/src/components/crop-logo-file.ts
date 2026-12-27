import { computeCenterCropRect, LOGO_JPEG_QUALITY, LOGO_OUTPUT_SIZE } from "@/lib/logo-image";

function loadImageElement(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Invalid image file"));
    };
    img.src = url;
  });
}

export async function cropLogoFile(file: File): Promise<File> {
  const canvas = document.createElement("canvas");
  canvas.width = LOGO_OUTPUT_SIZE;
  canvas.height = LOGO_OUTPUT_SIZE;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Canvas 2D context unavailable");
  }

  // Fill white background so transparent PNGs flatten cleanly into JPEG.
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, LOGO_OUTPUT_SIZE, LOGO_OUTPUT_SIZE);

  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(file);
    try {
      const { sx, sy, size } = computeCenterCropRect(bitmap.width, bitmap.height);
      ctx.drawImage(bitmap, sx, sy, size, size, 0, 0, LOGO_OUTPUT_SIZE, LOGO_OUTPUT_SIZE);
    } finally {
      bitmap.close();
    }
  } else {
    const img = await loadImageElement(file);
    const { sx, sy, size } = computeCenterCropRect(img.naturalWidth, img.naturalHeight);
    ctx.drawImage(img, sx, sy, size, size, 0, 0, LOGO_OUTPUT_SIZE, LOGO_OUTPUT_SIZE);
  }

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (result) => {
        if (result) resolve(result);
        else reject(new Error("Failed to encode logo image"));
      },
      "image/jpeg",
      LOGO_JPEG_QUALITY,
    );
  });

  return new File([blob], "logo.jpg", { type: "image/jpeg" });
}
