// SPDX-License-Identifier: GPL-3.0-only
export async function display(canvas, bytes, active) {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }))
  try {
    const image = new Image()
    await new Promise((resolve, reject) => {
      image.onerror = reject
      image.onload = resolve
      image.src = url
    })
    if (!active()) return
    if (canvas.width !== image.width || canvas.height !== image.height) {
      canvas.width = image.width
      canvas.height = image.height
    }
    canvas.getContext('2d').drawImage(image, 0, 0)
  } finally {
    URL.revokeObjectURL(url)
  }
}
