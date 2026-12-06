package api_test

import (
	"bytes"
	"image"
	"image/color"
	"math/bits"
	"testing"

	"github.com/J3vb/OwnCord/Server/api"
	"github.com/gen2brain/h265/heic"
	"github.com/gen2brain/h265/hevc"
)

// hbits writes the bit fields of a NAL unit's payload, most significant bit
// first.
type hbits struct {
	b []byte
	n int
}

func (w *hbits) bit(v uint64) {
	if w.n%8 == 0 {
		w.b = append(w.b, 0)
	}
	if v&1 != 0 {
		w.b[len(w.b)-1] |= 0x80 >> (w.n % 8)
	}
	w.n++
}

func (w *hbits) u(v uint64, n int) {
	for i := n - 1; i >= 0; i-- {
		w.bit(v >> uint(i))
	}
}

func (w *hbits) ue(v uint64) {
	n := bits.Len64(v + 1)
	w.u(0, n-1)
	w.u(v+1, n)
}

// trailing ends the payload with a one bit and zeros to the byte.
func (w *hbits) trailing() []byte {
	w.bit(1)
	for w.n%8 != 0 {
		w.bit(0)
	}
	return w.b
}

// nalOf is a NAL unit of the type with the payload, on the base layer, with
// the emulation prevention bytes a payload needs.
func nalOf(typ hevc.NALType, rbsp []byte) []byte {
	out := []byte{byte(typ) << 1, 1}
	zeros := 0
	for _, c := range rbsp {
		if zeros >= 2 && c <= 3 {
			out = append(out, 3)
			zeros = 0
		}
		out = append(out, c)
		if c == 0 {
			zeros++
		} else {
			zeros = 0
		}
	}
	return out
}

// hsps describes a sequence parameter set: a picture of w x h luma samples in
// 16-sample coding tree blocks.
type hsps struct {
	id, chroma, w, h      uint64
	depthLuma, depthChrom uint64 // bit depths minus 8
}

func (s hsps) nal() []byte {
	var w hbits
	w.u(0, 4)           // sps_video_parameter_set_id
	w.u(0, 3)           // sps_max_sub_layers_minus1
	w.u(1, 1)           // sps_temporal_id_nesting_flag
	w.u(0, 2)           // general_profile_space
	w.u(0, 1)           // general_tier_flag
	w.u(1, 5)           // general_profile_idc
	w.u(0x60000000, 32) // general_profile_compatibility_flags
	w.u(0, 48)          // source flags and constraint flags
	w.u(90, 8)          // general_level_idc
	w.ue(s.id)          // sps_seq_parameter_set_id
	w.ue(s.chroma)      // chroma_format_idc
	if s.chroma == 3 {
		w.bit(0) // separate_colour_plane_flag
	}
	w.ue(s.w)
	w.ue(s.h)
	w.bit(0)           // conformance_window_flag
	w.ue(s.depthLuma)  // bit_depth_luma_minus8
	w.ue(s.depthChrom) // bit_depth_chroma_minus8
	w.ue(4)            // log2_max_pic_order_cnt_lsb_minus4: 8-bit counts
	w.bit(1)           // sps_sub_layer_ordering_info_present_flag
	w.ue(4)            // sps_max_dec_pic_buffering_minus1
	w.ue(0)            // sps_max_num_reorder_pics
	w.ue(0)            // sps_max_latency_increase_plus1
	w.ue(0)            // log2_min_luma_coding_block_size_minus3: 8
	w.ue(1)            // log2_diff_max_min_luma_coding_block_size: 16
	w.ue(0)            // log2_min_luma_transform_block_size_minus2
	w.ue(1)            // log2_diff_max_min_luma_transform_block_size
	w.ue(1)            // max_transform_hierarchy_depth_inter
	w.ue(1)            // max_transform_hierarchy_depth_intra
	w.bit(0)           // scaling_list_enabled_flag
	w.bit(0)           // amp_enabled_flag
	w.bit(0)           // sample_adaptive_offset_enabled_flag
	w.bit(0)           // pcm_enabled_flag
	w.ue(0)            // num_short_term_ref_pic_sets
	w.bit(0)           // long_term_ref_pics_present_flag
	w.bit(0)           // sps_temporal_mvp_enabled_flag
	w.bit(1)           // strong_intra_smoothing_enabled_flag
	w.bit(0)           // vui_parameters_present_flag
	w.bit(0)           // sps_extension_present_flag
	return nalOf(hevc.NALSPS, w.trailing())
}

// hpps describes a picture parameter set.
type hpps struct {
	id, spsID uint64
	dependent bool   // dependent_slice_segments_enabled_flag
	extraBits uint64 // num_extra_slice_header_bits
}

func (p hpps) nal() []byte {
	var w hbits
	w.ue(p.id)
	w.ue(p.spsID)
	if p.dependent {
		w.bit(1)
	} else {
		w.bit(0)
	}
	w.bit(0)            // output_flag_present_flag
	w.u(p.extraBits, 3) // num_extra_slice_header_bits
	w.bit(0)            // sign_data_hiding_enabled_flag
	w.bit(0)            // cabac_init_present_flag
	w.ue(0)             // num_ref_idx_l0_default_active_minus1
	w.ue(0)             // num_ref_idx_l1_default_active_minus1
	w.ue(0)             // init_qp_minus26 (se 0)
	w.bit(0)            // constrained_intra_pred_flag
	w.bit(0)            // transform_skip_enabled_flag
	w.bit(0)            // cu_qp_delta_enabled_flag
	w.ue(0)             // pps_cb_qp_offset (se 0)
	w.ue(0)             // pps_cr_qp_offset (se 0)
	for range 9 {       // slice chroma QP offsets, weighted prediction (2),
		w.bit(0) // transquant bypass, tiles, entropy sync, loop filter across
	} // slices, deblocking control, scaling list
	w.bit(0) // lists_modification_present_flag
	w.ue(0)  // log2_parallel_merge_level_minus2
	w.bit(0) // slice_segment_header_extension_present_flag
	w.bit(0) // pps_extension_present_flag
	return nalOf(hevc.NALPPS, w.trailing())
}

// Slice types as slice_type codes them.
const (
	sliceB = 0
	sliceP = 1
	sliceI = 2
)

// hslice describes a slice segment: its NAL unit type, slice_type, and for a
// segment that does not start the picture its address in addrBits bits. A P or
// B slice that is not of an IDR picture names refs earlier and refs later
// pictures, none of them decoded.
type hslice struct {
	typ       hevc.NALType
	sliceType uint64
	pps       uint64
	notFirst  bool
	addr      uint64
	addrBits  int
	dependent bool // a dependent segment, for a PPS that allows them
	depFlag   bool // write dependent_slice_segment_flag
	extraBits int
	refs      uint64
}

func (s hslice) nal() []byte {
	var w hbits
	if s.notFirst {
		w.bit(0)
	} else {
		w.bit(1)
	}
	if s.typ >= hevc.NALBlaWLP && s.typ <= 23 {
		w.bit(0) // no_output_of_prior_pics_flag
	}
	w.ue(s.pps)
	if s.notFirst {
		if s.depFlag {
			if s.dependent {
				w.bit(1)
			} else {
				w.bit(0)
			}
		}
		w.u(s.addr, s.addrBits)
	}
	if !s.dependent {
		w.u(0, s.extraBits)
		w.ue(s.sliceType)
		if s.typ != hevc.NALIdrWRadl && s.typ != hevc.NALIdrNLP {
			w.u(1, 8)    // slice_pic_order_cnt_lsb
			w.bit(0)     // short_term_ref_pic_set_sps_flag
			w.ue(s.refs) // num_negative_pics
			w.ue(s.refs) // num_positive_pics
			for range 2 * s.refs {
				w.ue(0)  // delta_poc_minus1
				w.bit(1) // used_by_curr_pic_flag
			}
		}
		if s.sliceType != sliceI {
			w.bit(0) // num_ref_idx_active_override_flag
			if s.sliceType == sliceB {
				w.bit(0) // mvd_l1_zero_flag
			}
			w.ue(0) // five_minus_max_num_merge_cand
		}
		w.ue(0) // slice_qp_delta (se 0)
	}
	// The slice data after the header: nothing the layout check reads.
	return append(nalOf(s.typ, w.trailing()), 0x80, 0x55, 0xAA, 0x55, 0xAA, 0x55, 0xAA, 0x80)
}

// hvcCArray is one array of a decoder configuration record: its label and NAL units.
type hvcCArray struct {
	typ  hevc.NALType
	nals [][]byte
}

// hvcCOf is a decoder configuration record whose header declares the chroma
// format and bit depths (minus 8) given, with 4-byte NAL lengths.
func hvcCOf(chroma, depthLuma, depthChroma byte, arrays ...hvcCArray) []byte {
	body := []byte{1, 0x01, 0x60, 0, 0, 0, 0, 0, 0, 0, 0, 0, 90, 0xF0, 0, 0xFC,
		0xFC | chroma, 0xF8 | depthLuma, 0xF8 | depthChroma, 0, 0, 0x0F, byte(len(arrays))}
	for _, a := range arrays {
		body = append(body, 0x80|byte(a.typ))
		body = append(body, u16(len(a.nals))...)
		for _, n := range a.nals {
			body = append(body, u16(len(n))...)
			body = append(body, n...)
		}
	}
	return isoBox("hvcC", body)
}

// itemData is NAL units with 4-byte lengths, as an item's data holds them.
func itemData(nals ...[]byte) []byte {
	var out []byte
	for _, n := range nals {
		out = append(out, be32(uint32(len(n)))...)
		out = append(out, n...)
	}
	return out
}

// codedStill is the plain one-picture layout with this decoder configuration,
// declared size and item data.
func codedStill(t *testing.T, w, h uint32, hvcC, data []byte) []byte {
	t.Helper()
	l := plainLayout(t)
	l.data = data
	l.iloc = ilocV0([3]uint32{1, 0, uint32(len(data))})
	l.props = [][]byte{isoBox("ispe", be32(0), be32(w), be32(h)), hvcC}
	return l.build()
}

// unitsStill is a w x h 8-bit 4:2:0 still whose configuration holds one SPS
// and one PPS (both id 0) and whose item data holds the slices given.
func unitsStill(t *testing.T, w, h uint64, pps hpps, slices ...hslice) []byte {
	t.Helper()
	sps := hsps{chroma: 1, w: w, h: h}
	cfg := hvcCOf(1, 0, 0, hvcCArray{hevc.NALSPS, [][]byte{sps.nal()}}, hvcCArray{hevc.NALPPS, [][]byte{pps.nal()}})
	nals := make([][]byte, 0, len(slices))
	for _, s := range slices {
		nals = append(nals, s.nal())
	}
	return codedStill(t, uint32(w), uint32(h), cfg, itemData(nals...))
}

func validates(content []byte) error {
	_, err := api.ValidateHEICForTest(bytes.NewReader(content), int64(len(content)))
	return err
}

func TestHEICCodedUnits_IntraPicturesPass(t *testing.T) {
	t.Parallel()
	idr := hslice{typ: hevc.NALIdrNLP, sliceType: sliceI}
	cases := map[string][]byte{
		"an IDR picture of one intra slice": unitsStill(t, 64, 64, hpps{}, idr),
		"a CRA picture of one intra slice":  unitsStill(t, 64, 64, hpps{}, hslice{typ: hevc.NALCra, sliceType: sliceI}),
		"an IDR picture in two intra slices": unitsStill(t, 64, 64, hpps{}, idr,
			hslice{typ: hevc.NALIdrNLP, sliceType: sliceI, notFirst: true, addr: 8, addrBits: 4}),
		"an intra slice and a dependent segment": unitsStill(t, 64, 64, hpps{dependent: true}, idr,
			hslice{typ: hevc.NALIdrNLP, notFirst: true, addr: 8, addrBits: 4, depFlag: true, dependent: true}),
		"extra slice header bits": unitsStill(t, 64, 64, hpps{extraBits: 2},
			hslice{typ: hevc.NALIdrNLP, sliceType: sliceI, extraBits: 2}),
		"an SEI in the decoder configuration": codedStill(t, 64, 64, hvcCOf(1, 0, 0,
			hvcCArray{hevc.NALSPS, [][]byte{hsps{chroma: 1, w: 64, h: 64}.nal()}},
			hvcCArray{hevc.NALPPS, [][]byte{hpps{}.nal()}},
			hvcCArray{hevc.NALPrefixSEI, [][]byte{{byte(hevc.NALPrefixSEI) << 1, 1, 5, 1, 0, 0x80}}}),
			itemData(idr.nal())),
	}
	for name, content := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			if err := validates(content); err != nil {
				t.Fatalf("refused: %v", err)
			}
		})
	}
}

func TestHEICCodedUnits_OtherUnitsRefused(t *testing.T) {
	t.Parallel()
	idr := hslice{typ: hevc.NALIdrNLP, sliceType: sliceI}
	sps := hsps{chroma: 1, w: 64, h: 64}
	spsArr := hvcCArray{hevc.NALSPS, [][]byte{sps.nal()}}
	ppsArr := hvcCArray{hevc.NALPPS, [][]byte{hpps{}.nal()}}
	still := func(cfg []byte, slices ...hslice) []byte {
		nals := make([][]byte, 0, len(slices))
		for _, s := range slices {
			nals = append(nals, s.nal())
		}
		return codedStill(t, 64, 64, cfg, itemData(nals...))
	}
	cases := map[string][]byte{
		"a P slice that names pictures it does not have": unitsStill(t, 64, 64, hpps{},
			hslice{typ: hevc.NALTrailR, sliceType: sliceP, refs: 16}),
		"a B slice": unitsStill(t, 64, 64, hpps{},
			hslice{typ: hevc.NALTrailR, sliceType: sliceB, refs: 2}),
		"a CRA picture with a P slice": unitsStill(t, 64, 64, hpps{},
			hslice{typ: hevc.NALCra, sliceType: sliceP, refs: 16}),
		"an intra slice followed by a P slice": unitsStill(t, 64, 64, hpps{}, idr,
			hslice{typ: hevc.NALIdrNLP, sliceType: sliceP, notFirst: true, addr: 8, addrBits: 4}),
		"a slice whose picture parameter set is not in the configuration": unitsStill(t, 64, 64, hpps{},
			hslice{typ: hevc.NALIdrNLP, sliceType: sliceI, pps: 3}),
		"a slice address past the picture": unitsStill(t, 48, 48, hpps{}, idr, // 9 blocks, 4 address bits
			hslice{typ: hevc.NALIdrNLP, sliceType: sliceI, notFirst: true, addr: 12, addrBits: 4}),
		"a slice in the configuration's parameter set array": still(hvcCOf(1, 0, 0,
			spsArr, hvcCArray{hevc.NALPPS, [][]byte{hpps{}.nal(), hslice{typ: hevc.NALTrailR, sliceType: sliceP, refs: 16}.nal()}}), idr),
		"a slice in the configuration's SEI array": still(hvcCOf(1, 0, 0,
			spsArr, ppsArr, hvcCArray{hevc.NALPrefixSEI, [][]byte{idr.nal()}}), idr),
		"a slice array in the configuration": still(hvcCOf(1, 0, 0,
			spsArr, ppsArr, hvcCArray{hevc.NALIdrNLP, [][]byte{idr.nal()}}), idr),
		"an end of sequence unit in the configuration": still(hvcCOf(1, 0, 0,
			spsArr, ppsArr, hvcCArray{hevc.NALEOS, [][]byte{{byte(hevc.NALEOS) << 1, 1}}}), idr),
		"a sequence parameter set in the picture parameter set array": still(hvcCOf(1, 0, 0,
			spsArr, hvcCArray{hevc.NALPPS, [][]byte{hpps{}.nal(), hsps{chroma: 1, w: 8192, h: 8192}.nal()}}), idr),
		"a second sequence parameter set that together with the first exceeds the size bound": still(hvcCOf(1, 0, 0,
			hvcCArray{hevc.NALSPS, [][]byte{hsps{chroma: 1, w: 4096, h: 4096}.nal(), hsps{chroma: 1, w: 4096, h: 4096}.nal()}},
			ppsArr), idr),
		"a parameter set on a layer above the base layer": still(hvcCOf(1, 0, 0,
			spsArr, hvcCArray{hevc.NALPPS, [][]byte{hpps{}.nal(), func() []byte {
				n := hpps{}.nal()
				n[1] |= 1 << 3
				return n
			}()}}), idr),
		"a configuration header that declares a bit depth its SPS does not have":     still(hvcCOf(1, 2, 2, spsArr, ppsArr), idr),
		"a configuration header that declares a chroma format its SPS does not have": still(hvcCOf(3, 0, 0, spsArr, ppsArr), idr),
	}
	for name, content := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			if err := validates(content); err == nil {
				t.Fatal("accepted")
			}
		})
	}
}

// TestHEICCodedUnits_EncoderVariantsConvert: what the encoder writes, in each
// of its sample formats, still converts.
func TestHEICCodedUnits_EncoderVariantsConvert(t *testing.T) {
	for name, opts := range map[string]heic.EncodeOptions{
		"10-bit":         {Quality: 60, BitDepth: 10},
		"10-bit grid":    {Quality: 60, BitDepth: 10, Tile: 64},
		"4:4:4":          {Quality: 60, Chroma: heic.Chroma444},
		"4:2:2":          {Quality: 60, Chroma: heic.Chroma422},
		"monochrome":     {Quality: 60, Chroma: heic.ChromaGray},
		"lossless":       {Lossless: true},
		"sample offsets": {Quality: 60, SAO: true},
	} {
		t.Run(name, func(t *testing.T) {
			var buf bytes.Buffer
			if err := heic.Encode(&buf, solidImage(130, 70), opts); err != nil {
				t.Fatalf("heic.Encode: %v", err)
			}
			heicConverts(t, buf.Bytes())
		})
	}
}

// TestHEICCodedUnits_ColorModelFromSequence: the color model a conversion is
// sized by follows the samples the sequence parameter sets declare, for a
// grid too, whose own item has no decoder configuration.
func TestHEICCodedUnits_ColorModelFromSequence(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		opts heic.EncodeOptions
		want color.Model
	}{
		"8-bit still":  {heic.EncodeOptions{Quality: 60}, color.NRGBAModel},
		"10-bit still": {heic.EncodeOptions{Quality: 60, BitDepth: 10}, color.NRGBA64Model},
		"10-bit grid":  {heic.EncodeOptions{Quality: 60, BitDepth: 10, Tile: 64}, color.NRGBA64Model},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			var buf bytes.Buffer
			if err := heic.Encode(&buf, image.Image(solidImage(130, 70)), tc.opts); err != nil {
				t.Fatalf("heic.Encode: %v", err)
			}
			cfg, err := api.ConvertedSizeForTest(bytes.NewReader(buf.Bytes()), "image/heic")
			if err != nil {
				t.Fatal(err)
			}
			if cfg.ColorModel != tc.want || cfg.Width != 130 || cfg.Height != 70 {
				t.Fatalf("got %dx%d %v, want 130x70 %v", cfg.Width, cfg.Height, cfg.ColorModel, tc.want)
			}
		})
	}
}
