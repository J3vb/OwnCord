package api

// heic_nal.go checks the coded pictures of a HEIC: every NAL unit of the
// decoder configuration, and the NAL units of each image item, from their
// headers and slice segment headers only.

import (
	"io"
	"math/bits"

	"github.com/gen2brain/h265/hevc"
)

type heicBudget struct {
	pixels int64  // coded pixels left over all images
	nals   int    // NAL units left to walk
	bytes  uint64 // item data bytes left, the file size to begin with
}

type bitReader struct {
	b   []byte
	pos int
	bad bool
}

func (r *bitReader) bit() uint32 {
	if r.pos>>3 >= len(r.b) {
		r.bad = true
		return 0
	}
	v := uint32(r.b[r.pos>>3]>>(7-uint(r.pos&7))) & 1
	r.pos++
	return v
}

func (r *bitReader) ue() uint32 {
	zeros := 0
	for r.bit() == 0 {
		if r.bad || zeros >= 31 {
			r.bad = true
			return 0
		}
		zeros++
	}
	var v uint32
	for range zeros {
		v = v<<1 | r.bit()
	}
	return v + (1 << zeros) - 1
}

func (r *bitReader) bits(n int) uint32 {
	var v uint32
	for range n {
		v = v<<1 | r.bit()
	}
	return v
}

// hevcSeq is what the check keeps of a sequence parameter set.
type hevcSeq struct {
	ok     bool
	pixels int64  // luma samples in a picture
	ctbs   uint32 // coding tree blocks in a picture
	depth  int    // the deeper of the luma and chroma sample bit depths
}

// hevcPic is what the check keeps of a picture parameter set.
type hevcPic struct {
	ok              bool
	seq             uint32 // pps_seq_parameter_set_id
	dependentSlices bool   // dependent_slice_segments_enabled_flag
	extraBits       int    // num_extra_slice_header_bits
}

// hevcConfig is a decoder configuration record as the decoder takes it in:
// every NAL unit of every array, in order, a later parameter set replacing an
// earlier one with its id.
type hevcConfig struct {
	lengthSize uint64
	pixels     int64 // the luma samples of all its sequence parameter sets together
	depth      int   // the deepest sample bit depth of its sequence parameter sets
	seqs       [16]hevcSeq
	pics       [64]hevcPic
}

// hevcFormat is the sample format a sequence declares: chroma_format_idc and
// the luma and chroma bit depths.
type hevcFormat struct {
	chroma, depthLuma, depthChroma uint32
}

// parseSPS reads a sequence parameter set, which must have no sub-layers (a
// still has none), as far as the size of its pictures, their sample format
// and their coding tree blocks.
func parseSPS(u hevc.NALUnit) (id uint32, s hevcSeq, f hevcFormat, err error) {
	if u.Type != hevc.NALSPS || len(u.RBSP) < 14 || (u.RBSP[0]>>1)&7 != 0 {
		return 0, hevcSeq{}, hevcFormat{}, refuse("parameter set")
	}
	r := bitReader{b: u.RBSP[13:]} // after the id byte and profile_tier_level
	id = r.ue()
	f.chroma = r.ue()
	if f.chroma == 3 {
		r.bit() // separate_colour_plane_flag
	}
	w, h := int64(r.ue()), int64(r.ue())
	if r.bad || id > 15 || f.chroma > 3 || w <= 0 || h <= 0 || w > 1<<16 || h > 1<<16 {
		return 0, hevcSeq{}, hevcFormat{}, refuse("parameter set size")
	}
	ctbLog2, ok := readSPSFormat(&r, &f)
	if !ok {
		return 0, hevcSeq{}, hevcFormat{}, refuse("parameter set format")
	}
	ctb := int64(1) << ctbLog2
	s = hevcSeq{
		ok:     true,
		pixels: w * h,
		ctbs:   uint32(((w + ctb - 1) / ctb) * ((h + ctb - 1) / ctb)), //nolint:gosec // at most 4096 x 4096
		depth:  int(max(f.depthLuma, f.depthChroma)),
	}
	return id, s, f, nil
}

// readSPSFormat reads a sequence parameter set from conformance_window_flag
// to the coding block sizes: the bit depths into f, and the log2 size of its
// coding tree blocks.
func readSPSFormat(r *bitReader, f *hevcFormat) (ctbLog2 uint32, ok bool) {
	if r.bit() == 1 { // conformance_window_flag
		for range 4 {
			r.ue()
		}
	}
	f.depthLuma, f.depthChroma = r.ue()+8, r.ue()+8
	r.ue()  // log2_max_pic_order_cnt_lsb_minus4
	r.bit() // sps_sub_layer_ordering_info_present_flag, one sub-layer either way
	for range 3 {
		r.ue() // the picture buffering of the one sub-layer
	}
	minCb, diffCb := r.ue(), r.ue()
	ctbLog2 = minCb + 3 + diffCb
	ok = !r.bad && f.depthLuma <= 16 && f.depthChroma <= 16 && minCb <= 3 && diffCb <= 3 &&
		ctbLog2 >= 4 && ctbLog2 <= 6
	return ctbLog2, ok
}

// parsePPS reads a picture parameter set as far as the slice segment header
// needs it.
func parsePPS(u hevc.NALUnit) (id uint32, p hevcPic, err error) {
	r := bitReader{b: u.RBSP}
	id = r.ue()
	p.seq = r.ue()
	p.dependentSlices = r.bit() == 1
	r.bit() // output_flag_present_flag
	p.extraBits = int(r.bits(3))
	if r.bad || id > 63 || p.seq > 15 {
		return 0, hevcPic{}, refuse("picture parameter set")
	}
	p.ok = true
	return id, p, nil
}

// parseHvcC reads the decoder configuration of a coded image. Every NAL unit
// in it is judged by its own header, which is how the decoder takes it in:
// only parameter sets and SEI on the base layer, each in the array its type
// labels. Every sequence parameter set is charged to the pixel budget, and
// each must have the sample format the record's header declares.
func parseHvcC(body []byte) (cfg hevcConfig, err error) {
	if len(body) < 23 || body[0] != 1 {
		return hevcConfig{}, refuse("decoder configuration")
	}
	format := hevcFormat{chroma: uint32(body[16] & 3), depthLuma: uint32(body[17]&7) + 8, depthChroma: uint32(body[18]&7) + 8}
	cfg.lengthSize = uint64(body[21]&3) + 1
	arrays, rest := int(body[22]), body[23:]
	for range arrays {
		if len(rest) < 3 {
			return hevcConfig{}, refuse("decoder configuration")
		}
		label, n := hevc.NALType(rest[0]&0x3f), int(rest[1])<<8|int(rest[2])
		rest = rest[3:]
		for range n {
			if len(rest) < 2 {
				return hevcConfig{}, refuse("decoder configuration")
			}
			l := int(rest[0])<<8 | int(rest[1])
			if len(rest) < 2+l {
				return hevcConfig{}, refuse("decoder configuration")
			}
			if err := cfg.add(rest[2:2+l], label, format); err != nil {
				return hevcConfig{}, err
			}
			rest = rest[2+l:]
		}
	}
	if cfg.pixels == 0 {
		return hevcConfig{}, refuse("no parameter set")
	}
	return cfg, nil
}

// add takes in one NAL unit of the configuration, from an array labelled
// label, whose header declares format.
func (c *hevcConfig) add(nal []byte, label hevc.NALType, format hevcFormat) error {
	u, ok := hevc.ParseNAL(nal)
	if !ok || u.LayerID != 0 || u.Type != label {
		return refuse("decoder configuration unit")
	}
	switch u.Type {
	case hevc.NALVPS, hevc.NALPrefixSEI, hevc.NALSuffixSEI:
		return nil
	case hevc.NALSPS:
		id, s, f, err := parseSPS(u)
		if err != nil {
			return err
		}
		if f != format {
			return refuse("parameter set format differs from the configuration")
		}
		c.seqs[id] = s
		c.pixels += s.pixels
		c.depth = max(c.depth, s.depth)
		return nil
	case hevc.NALPPS:
		id, p, err := parsePPS(u)
		if err != nil {
			return err
		}
		c.pics[id] = p
		return nil
	default:
		return refuse("decoder configuration unit type")
	}
}

// checkCoded holds one coded image item to the layout: located inside the
// file, a decoder configuration whose pictures fit the budget, and item data
// that is exactly one picture of intra slice NAL units on the base layer. It
// returns the deepest sample bit depth of the configuration.
func (m *heicMeta) checkCoded(r io.ReaderAt, id uint32, budget *heicBudget) (depth int, err error) {
	body, found := m.property(id, "hvcC")
	ext, located := m.extents[id]
	if !found || !located || m.inIdat[id] {
		return 0, refuse("coded image not locatable")
	}
	cfg, err := parseHvcC(body)
	if err != nil {
		return 0, err
	}
	total := extentsTotal(ext)
	if cfg.pixels > heicMaxPixels || cfg.pixels > budget.pixels || total > budget.bytes {
		return 0, refuse("coded images too large")
	}
	budget.pixels -= cfg.pixels
	budget.bytes -= total
	pictures, err := walkNALs(r, ext, &cfg, budget)
	if err != nil {
		return 0, err
	}
	if pictures != 1 {
		return 0, refuse("coded image is not one picture")
	}
	return cfg.depth, nil
}

// heicSliceHeadBytes is how much of a slice segment NAL unit is read to reach
// its slice_type: the header fields before it take at most 9 bytes, and
// emulation prevention bytes can add half as many again.
const heicSliceHeadBytes = 32

// walkNALs walks the length-prefixed NAL units of an item's data and returns
// how many pictures start in it. Only intra slice segments of the base layer
// whose parameter sets the configuration holds, access unit delimiters and
// SEI may appear.
func walkNALs(r io.ReaderAt, ext []heicExtent, cfg *hevcConfig, budget *heicBudget) (pictures int, err error) {
	total := extentsTotal(ext)
	lengthSize := cfg.lengthSize
	var pos uint64
	for pos < total {
		if budget.nals == 0 {
			return 0, refuse("too many NAL units")
		}
		budget.nals--
		var lenBuf [4]byte
		if err := extentsAt(r, ext, pos, lenBuf[:lengthSize]); err != nil {
			return 0, err
		}
		var n uint64
		for _, c := range lenBuf[:lengthSize] {
			n = n<<8 | uint64(c)
		}
		pos += lengthSize
		if n < 3 || n > total-pos {
			return 0, refuse("NAL unit size")
		}
		var head [heicSliceHeadBytes]byte
		got := head[:min(n, heicSliceHeadBytes)]
		if err := extentsSpan(r, ext, pos, got); err != nil {
			return 0, err
		}
		starts, err := cfg.startsPicture(got)
		if err != nil {
			return 0, err
		}
		if starts {
			pictures++
		}
		pos += n
	}
	return pictures, nil
}

// startsPicture reports whether the NAL unit that begins with head is the
// first slice segment of a picture, and refuses what is not allowed.
func (c *hevcConfig) startsPicture(head []byte) (bool, error) {
	nal, ok := hevc.ParseNAL(head)
	if !ok || nal.LayerID != 0 {
		return false, refuse("NAL unit header")
	}
	switch {
	case nal.Type.IsVCL():
		// Slice segments of the base layer only; the reserved types are not slices.
		if (nal.Type > hevc.NALRaslR && nal.Type < hevc.NALBlaWLP) || nal.Type > hevc.NALCra {
			return false, refuse("NAL unit type")
		}
		return c.intraSlice(nal)
	case nal.Type == hevc.NALAUD, nal.Type == hevc.NALPrefixSEI, nal.Type == hevc.NALSuffixSEI:
		return false, nil
	}
	return false, refuse("NAL unit type")
}

// intraSlice reads a slice segment header as far as its slice_type and
// refuses a segment that is not an intra slice (a dependent segment carries
// the type of the independent one before it) or that names parameter sets
// the configuration does not hold. It reports whether the segment is the
// first of its picture.
func (c *hevcConfig) intraSlice(nal hevc.NALUnit) (first bool, err error) {
	r := bitReader{b: nal.RBSP}
	first = r.bit() == 1
	if nal.Type >= hevc.NALBlaWLP && nal.Type <= 23 {
		r.bit() // no_output_of_prior_pics_flag
	}
	ppsID := r.ue()
	if r.bad || ppsID >= uint32(len(c.pics)) || !c.pics[ppsID].ok || !c.seqs[c.pics[ppsID].seq].ok {
		return false, refuse("slice parameter set")
	}
	p := c.pics[ppsID]
	s := c.seqs[p.seq]
	dependent := false
	if !first {
		if p.dependentSlices {
			dependent = r.bit() == 1
		}
		if addr := r.bits(bits.Len32(s.ctbs - 1)); addr >= s.ctbs {
			return false, refuse("slice address")
		}
	}
	if !dependent {
		r.bits(p.extraBits) // slice_reserved_flag
		if typ := r.ue(); typ != hevcSliceI {
			return false, refuse("slice type")
		}
	}
	if r.bad {
		return false, refuse("slice header")
	}
	return first, nil
}

// hevcSliceI is slice_type for an intra slice.
const hevcSliceI = 2
