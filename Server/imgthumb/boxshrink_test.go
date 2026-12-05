package imgthumb

import (
	"bytes"
	"image"
	"image/color"
	"image/jpeg"
	"math"
	"runtime"
	"testing"

	xdraw "golang.org/x/image/draw"
)

// photoJPEG draws a scene the way a phone photo frames one (sky gradient, wavy horizon, sun disc, a building
// with a window grid, a pole, textured ground, sensor grain), every feature sized relative to the frame, and
// returns it as a decoded 4:2:0 JPEG.
func photoJPEG(t *testing.T, w, h int) *image.YCbCr {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	fw, fh := float64(w), float64(h)
	for y := range h {
		for x := range w {
			fx, fy := float64(x)/fw, float64(y)/fh
			var r, g, b float64
			switch {
			case math.Abs(fx-0.7) < 0.0015 && fy > 0.18:
				r, g, b = 35, 30, 28
			case fx >= 0.12 && fx < 0.38 && fy >= 0.22 && fy < 0.62:
				r, g, b = 150, 140, 128
				if math.Mod((fx-0.12)*60, 1) < 0.55 && math.Mod((fy-0.22)*30, 1) < 0.55 {
					r, g, b = 40, 55, 75
				}
			case math.Hypot((fx-0.82)*fw, (fy-0.2)*fh) < 0.07*fh:
				r, g, b = 252, 238, 196
			case fy < 0.5+0.04*math.Sin(fx*9)+0.01*math.Sin(fx*83):
				r, g, b = 110+80*fy, 160+60*fy, 235-60*fy
			default:
				s := 0.5 + 0.25*math.Sin(fx*37+fy*11) + 0.25*math.Sin(fx*13-fy*29)
				r, g, b = 50+50*s, 80+60*s, 30+25*s
			}
			grain := float64((x*7919+y*104729)%9) - 4
			img.SetRGBA(x, y, color.RGBA{clamp8(r + grain), clamp8(g + grain), clamp8(b + grain), 0xff})
		}
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 90}); err != nil {
		t.Fatal(err)
	}
	dec, err := jpeg.Decode(&buf)
	if err != nil {
		t.Fatal(err)
	}
	ycc, ok := dec.(*image.YCbCr)
	if !ok {
		t.Fatalf("decoded %T, want *image.YCbCr", dec)
	}
	return ycc
}

func clamp8(v float64) uint8 { return uint8(max(0, min(255, math.Round(v)))) }

func psnr(t *testing.T, a, b *image.RGBA) float64 {
	t.Helper()
	if a.Rect != b.Rect {
		t.Fatalf("sizes differ: %v %v", a.Rect, b.Rect)
	}
	var se float64
	for i := range a.Pix {
		d := float64(a.Pix[i]) - float64(b.Pix[i])
		se += d * d
	}
	if se == 0 {
		return math.Inf(1)
	}
	return 10 * math.Log10(255*255/(se/float64(len(a.Pix))))
}

func scaledBy(src image.Image, w, h int, k xdraw.Interpolator) *image.RGBA {
	dst := image.NewRGBA(image.Rect(0, 0, w, h))
	k.Scale(dst, dst.Bounds(), src, src.Bounds(), xdraw.Src, nil)
	return dst
}

// A photo many times the box is pre-shrunk, and its thumbnail stays within 1.5 dB of the bilinear kernel's
// distance to a sharp reference (Catmull-Rom straight from the full image) and at least 50 dB PSNR from the
// bilinear thumbnail itself.
func TestScaleTo_PhotoKeepsQuality(t *testing.T) {
	for _, tc := range []struct{ w, h, dw, dh int }{
		{1008, 756, 200, 150}, // a 12-megapixel photo to 800, at a quarter of the scale: factor 2
		{1200, 900, 150, 112}, // factor 4
		{1206, 900, 200, 149}, // factor 3
		{1202, 902, 150, 113}, // 4 and 3 leave a remainder: factor 2
	} {
		src := photoJPEG(t, tc.w, tc.h)
		ref := scaledBy(src, tc.dw, tc.dh, xdraw.CatmullRom)
		old := scaledBy(src, tc.dw, tc.dh, xdraw.BiLinear)
		got := image.NewRGBA(image.Rect(0, 0, tc.dw, tc.dh))
		scaleTo(got, src)
		pOld, pNew, pSame := psnr(t, old, ref), psnr(t, got, ref), psnr(t, got, old)
		t.Logf("%dx%d -> %dx%d: bilinear %.1f dB, pre-shrunk %.1f dB vs reference; %.1f dB apart", tc.w, tc.h, tc.dw, tc.dh, pOld, pNew, pSame)
		if pNew < pOld-1.5 {
			t.Errorf("%dx%d: pre-shrunk thumbnail %.1f dB from the reference, bilinear alone %.1f dB", tc.w, tc.h, pNew, pOld)
		}
		if pSame < 50 {
			t.Errorf("%dx%d: pre-shrunk thumbnail is %.1f dB from the bilinear one, want >= 50", tc.w, tc.h, pSame)
		}
	}
}

// Under four times the box, with no whole factor that divides both sides, or for a source that is not
// YCbCr, the kernel runs on the source as before.
func TestScaleTo_SmallRatioAndOtherModelsUnchanged(t *testing.T) {
	photo := photoJPEG(t, 640, 480)
	rgba := scaledBy(photo, 640, 480, xdraw.NearestNeighbor)
	for _, tc := range []struct {
		src    image.Image
		dw, dh int
	}{{photo, 400, 300}, {photo, 200, 150}, {rgba, 100, 75}, {photoJPEG(t, 1203, 901), 150, 112}} {
		got := image.NewRGBA(image.Rect(0, 0, tc.dw, tc.dh))
		scaleTo(got, tc.src)
		if want := scaledBy(tc.src, tc.dw, tc.dh, xdraw.BiLinear); !bytes.Equal(got.Pix, want.Pix) {
			t.Errorf("%T to %dx%d: output differs from the plain kernel", tc.src, tc.dw, tc.dh)
		}
	}
}

func TestShrinkFactor(t *testing.T) {
	for _, tc := range []struct{ sw, sh, dw, dh, want int }{
		{4032, 3024, 800, 600, 2},
		{6000, 4000, 800, 533, 2},
		{6000, 3999, 800, 533, 3},
		{4000, 3000, 800, 600, 2},
		{8000, 6000, 800, 600, 5},
		{1920, 1080, 800, 450, 1},
		{3199, 2400, 800, 600, 1},
		{4001, 3000, 800, 600, 1},
		{1202, 902, 150, 113, 2},
		{1500, 1000, 128, 85, 5},
		{5998, 4000, 128, 85, 1}, // only 2 divides both, and that image would outweigh the scratch it saves
		{2998, 2000, 128, 85, 1},
	} {
		if got := shrinkFactor(tc.sw, tc.sh, tc.dw, tc.dh); got != tc.want {
			t.Errorf("shrinkFactor(%dx%d -> %dx%d) = %d, want %d", tc.sw, tc.sh, tc.dw, tc.dh, got, tc.want)
		}
	}
}

func allocatedBy(f func()) uint64 {
	var before, after runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&before)
	f()
	runtime.ReadMemStats(&after)
	return after.TotalAlloc - before.TotalAlloc
}

// For a small box the pre-shrink is taken only when it allocates less than the kernel alone would.
func TestScaleTo_SmallBoxNeverAllocatesMore(t *testing.T) {
	for _, tc := range []struct {
		w, h, dw, dh int
		shrinks      bool
	}{
		{1500, 1000, 128, 85, true},
		{2998, 2000, 128, 85, false},
	} {
		src := image.NewYCbCr(image.Rect(0, 0, tc.w, tc.h), image.YCbCrSubsampleRatio420)
		for i := range src.Y {
			src.Y[i] = uint8(i)
		}
		if got := shrinkFactor(tc.w, tc.h, tc.dw, tc.dh) >= 2; got != tc.shrinks {
			t.Errorf("%dx%d -> %d: pre-shrinks %v, want %v", tc.w, tc.h, tc.dw, got, tc.shrinks)
		}
		dst := image.NewRGBA(image.Rect(0, 0, tc.dw, tc.dh))
		plain := allocatedBy(func() { xdraw.BiLinear.Scale(dst, dst.Bounds(), src, src.Bounds(), xdraw.Src, nil) })
		got := allocatedBy(func() { scaleTo(dst, src) })
		if got > plain+64<<10 {
			t.Errorf("%dx%d -> %d: scaleTo allocated %d bytes, the kernel alone %d", tc.w, tc.h, tc.dw, got, plain)
		}
		if tc.shrinks && got >= plain {
			t.Errorf("%dx%d -> %d: pre-shrink allocated %d bytes, not less than the kernel's %d", tc.w, tc.h, tc.dw, got, plain)
		}
	}
}

// The box average reads each chroma layout and an offset rectangle the way image.YCbCr does.
func TestBoxShrinkYCbCr_MatchesPerPixelAverage(t *testing.T) {
	ratios := []image.YCbCrSubsampleRatio{
		image.YCbCrSubsampleRatio444, image.YCbCrSubsampleRatio422, image.YCbCrSubsampleRatio420,
		image.YCbCrSubsampleRatio440, image.YCbCrSubsampleRatio411, image.YCbCrSubsampleRatio410,
	}
	for _, ratio := range ratios {
		full := image.NewYCbCr(image.Rect(0, 0, 39, 41), ratio)
		for i := range full.Y {
			full.Y[i] = uint8(i * 37 % 251)
		}
		for i := range full.Cb {
			full.Cb[i], full.Cr[i] = uint8(i*53%241), uint8(i*29%239)
		}
		sub, ok := full.SubImage(image.Rect(3, 5, 39, 41)).(*image.YCbCr)
		if !ok {
			t.Fatal("SubImage is not YCbCr")
		}
		hs, vs, known := chromaShift(ratio)
		if !known {
			t.Fatalf("%v: no chroma shift", ratio)
		}
		for _, k := range []int{2, 3, 4, 6} {
			got := boxShrinkYCbCr(sub, k, hs, vs)
			b := sub.Rect
			if got.Rect.Dx() != b.Dx()/k || got.Rect.Dy() != b.Dy()/k {
				t.Fatalf("%v k=%d: %v from %v", ratio, k, got.Rect, b)
			}
			n := uint32(k * k)
			for oy := range got.Rect.Dy() {
				for ox := range got.Rect.Dx() {
					var sy, scb, scr uint32
					for y := b.Min.Y + oy*k; y < b.Min.Y+(oy+1)*k; y++ {
						for x := b.Min.X + ox*k; x < b.Min.X+(ox+1)*k; x++ {
							c := sub.YCbCrAt(x, y)
							sy, scb, scr = sy+uint32(c.Y), scb+uint32(c.Cb), scr+uint32(c.Cr)
						}
					}
					r, g, bl := color.YCbCrToRGB(uint8((sy+n/2)/n), uint8((scb+n/2)/n), uint8((scr+n/2)/n))
					if want, at := (color.RGBA{r, g, bl, 0xff}), got.RGBAAt(ox, oy); want != at {
						t.Fatalf("%v k=%d (%d,%d): %v, want %v", ratio, k, ox, oy, at, want)
					}
				}
			}
		}
	}
}
