package imgthumb

import (
	"image"
	"image/color"

	xdraw "golang.org/x/image/draw"
)

// scaleTo scales src into dst with the bilinear kernel. A YCbCr source (a decoded JPEG, or a lossy WebP
// without alpha) at least four times dst's size is first averaged down by a whole factor that divides both
// its sides, to no less than twice dst's size, so the kernel resamples only the last step: its cost and
// scratch buffer grow with the source height times dst's width.
func scaleTo(dst *image.RGBA, src image.Image) {
	if ycc, ok := src.(*image.YCbCr); ok && ycc.Rect.Min.X >= 0 && ycc.Rect.Min.Y >= 0 {
		hs, vs, known := chromaShift(ycc.SubsampleRatio)
		if k := shrinkFactor(ycc.Rect.Dx(), ycc.Rect.Dy(), dst.Rect.Dx(), dst.Rect.Dy()); known && k >= 2 {
			src = boxShrinkYCbCr(ycc, k, hs, vs)
		}
	}
	xdraw.BiLinear.Scale(dst, dst.Bounds(), src, src.Bounds(), xdraw.Src, nil)
}

// kernelScratchBytes is what the bilinear kernel allocates to scale an image sh pixels high to dw wide: one
// [4]float64 per dst column per source row.
const kernelScratchBytes = 32

// shrinkFactor is the largest k of at most half the scale ratio that divides both source sides, or 1. A
// factor that left a remainder would shift the picture by up to half a thumbnail pixel. It is also 1 when
// the shrunk image would take more memory than it saves in kernel scratch, as for a small box.
func shrinkFactor(sw, sh, dw, dh int) int {
	for k := min(sw/dw, sh/dh) / 2; k >= 2; k-- {
		if sw%k != 0 || sh%k != 0 {
			continue
		}
		shrunk := (sw / k) * (sh / k) * 4
		saved := dw * (sh - sh/k) * kernelScratchBytes
		if shrunk >= saved {
			return 1
		}
		return k
	}
	return 1
}

// chromaShift is how far a luma coordinate shifts right to give its chroma coordinate, as image.YCbCr's
// COffset divides it for a non-negative rectangle.
func chromaShift(r image.YCbCrSubsampleRatio) (h, v uint, ok bool) {
	switch r {
	case image.YCbCrSubsampleRatio444:
		return 0, 0, true
	case image.YCbCrSubsampleRatio422:
		return 1, 0, true
	case image.YCbCrSubsampleRatio420:
		return 1, 1, true
	case image.YCbCrSubsampleRatio440:
		return 0, 1, true
	case image.YCbCrSubsampleRatio411:
		return 2, 0, true
	case image.YCbCrSubsampleRatio410:
		return 2, 1, true
	}
	return 0, 0, false
}

// boxShrinkYCbCr averages each k by k block of src, whose sides k divides, into one opaque pixel.
func boxShrinkYCbCr(src *image.YCbCr, k int, hs, vs uint) *image.RGBA {
	b := src.Rect
	ow, oh := b.Dx()/k, b.Dy()/k
	out := image.NewRGBA(image.Rect(0, 0, ow, oh))
	sums := make([]int, 3*ow)
	n := k * k
	for oy := range oh {
		clear(sums)
		for y := b.Min.Y + oy*k; y < b.Min.Y+(oy+1)*k; y++ {
			yRow := src.Y[(y-b.Min.Y)*src.YStride:]
			cOff := (y>>vs - b.Min.Y>>vs) * src.CStride
			cbRow, crRow := src.Cb[cOff:], src.Cr[cOff:]
			x := b.Min.X
			for ox := range ow {
				var sy, scb, scr int
				for range k {
					ci := x>>hs - b.Min.X>>hs
					sy += int(yRow[x-b.Min.X])
					scb += int(cbRow[ci])
					scr += int(crRow[ci])
					x++
				}
				s := sums[3*ox : 3*ox+3 : 3*ox+3]
				s[0] += sy
				s[1] += scb
				s[2] += scr
			}
		}
		row := out.Pix[oy*out.Stride:]
		for ox := range ow {
			s := sums[3*ox : 3*ox+3 : 3*ox+3]
			r, g, bl := color.YCbCrToRGB(meanByte(s[0], n), meanByte(s[1], n), meanByte(s[2], n))
			px := row[4*ox : 4*ox+4 : 4*ox+4]
			px[0], px[1], px[2], px[3] = r, g, bl, 0xff
		}
	}
	return out
}

// meanByte rounds sum/n, the mean of n bytes.
func meanByte(sum, n int) uint8 {
	return uint8((sum + n/2) / n) //nolint:gosec // G115: the mean of bytes is a byte
}
