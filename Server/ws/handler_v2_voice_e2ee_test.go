package ws

import (
	"context"
	"encoding/base64"
	"errors"
	"strings"
	"testing"
)

// validB64Key is a valid base64-encoded P-256 public key (65 bytes uncompressed).
var validB64Key = base64.StdEncoding.EncodeToString(make([]byte, 65))

func TestVoiceE2EEAnnounceV2_HappyPath(t *testing.T) {
	t.Parallel()
	deps := VoiceDeps{}
	cmd := VoiceE2EEAnnounceCmd{userID: 1, PublicKey: validB64Key, Signature: validB64Sig}
	info := ClientInfo{UserID: 1, Username: "alice", VoiceChannelID: 100}

	result := handleVoiceE2EEAnnounceV2(context.Background(), cmd, info, deps)

	if result.Error != nil {
		t.Fatalf("unexpected error: %v", result.Error)
	}

	// Should set the E2EE public key on the client via Result.
	if result.SetE2EEAnnounce == nil {
		t.Fatal("expected SetE2EEAnnounce to be set")
	}
	if result.SetE2EEAnnounce.announce.key != validB64Key {
		t.Errorf("expected SetE2EEAnnounce key %q, got %q", validB64Key, result.SetE2EEAnnounce.announce.key)
	}

	// The relay goes to the voice channel, from the applier.
	if len(result.Events) != 0 {
		t.Fatalf("expected no direct events, got %d", len(result.Events))
	}
	evt := result.SetE2EEAnnounce.relay
	if evt.VoiceChannelID() != 100 {
		t.Errorf("expected voice channel 100, got %d", evt.VoiceChannelID())
	}
	if evt.ExcludeUserID() != 1 {
		t.Errorf("expected exclude user 1, got %d", evt.ExcludeUserID())
	}
}

func TestVoiceE2EEAnnounceV2_NotInVoiceChannel(t *testing.T) {
	t.Parallel()
	deps := VoiceDeps{}
	cmd := VoiceE2EEAnnounceCmd{userID: 1, PublicKey: validB64Key}
	info := ClientInfo{UserID: 1, VoiceChannelID: 0}

	result := handleVoiceE2EEAnnounceV2(context.Background(), cmd, info, deps)

	requireClientErrorCode(t, result.Error, ErrCodeVoiceError, "expected error for not in voice channel")
}

func TestVoiceE2EEAnnounceV2_EmptyPublicKey(t *testing.T) {
	t.Parallel()
	deps := VoiceDeps{}
	cmd := VoiceE2EEAnnounceCmd{userID: 1, PublicKey: ""}
	info := ClientInfo{UserID: 1, VoiceChannelID: 100}

	result := handleVoiceE2EEAnnounceV2(context.Background(), cmd, info, deps)

	requireClientErrorCode(t, result.Error, ErrCodeBadPayload, "expected error for empty public_key")
}

func TestVoiceE2EEAnnounceV2_PublicKeyTooLarge(t *testing.T) {
	t.Parallel()
	deps := VoiceDeps{}
	largeKey := strings.Repeat("A", 129)
	cmd := VoiceE2EEAnnounceCmd{userID: 1, PublicKey: largeKey}
	info := ClientInfo{UserID: 1, VoiceChannelID: 100}

	result := handleVoiceE2EEAnnounceV2(context.Background(), cmd, info, deps)

	requireClientErrorCode(t, result.Error, ErrCodeBadPayload, "expected error for oversized public_key")
}

func TestVoiceE2EEAnnounceV2_InvalidBase64(t *testing.T) {
	t.Parallel()
	deps := VoiceDeps{}
	cmd := VoiceE2EEAnnounceCmd{userID: 1, PublicKey: "not-valid-base64!!!"}
	info := ClientInfo{UserID: 1, VoiceChannelID: 100}

	result := handleVoiceE2EEAnnounceV2(context.Background(), cmd, info, deps)

	requireClientErrorCode(t, result.Error, ErrCodeBadPayload, "expected error for invalid base64")
}

func TestVoiceE2EEAnnounceV2_NoReply(t *testing.T) {
	t.Parallel()
	deps := VoiceDeps{}
	cmd := VoiceE2EEAnnounceCmd{userID: 1, PublicKey: validB64Key}
	info := ClientInfo{UserID: 1, VoiceChannelID: 100}

	result := handleVoiceE2EEAnnounceV2(context.Background(), cmd, info, deps)

	if result.Reply != nil {
		t.Errorf("expected no reply, got %s", result.Reply)
	}
}

// ─── voice_e2ee_announce signature (F3 identity keys + TOFU) ────────────────

// validB64Sig is a valid base64-encoded 64-byte ECDSA P-256 signature (r||s).
var validB64Sig = base64.StdEncoding.EncodeToString(make([]byte, 64))

func TestVoiceE2EEAnnounceV2_SignatureStored(t *testing.T) {
	t.Parallel()
	deps := VoiceDeps{}
	cmd := VoiceE2EEAnnounceCmd{userID: 1, PublicKey: validB64Key, Signature: validB64Sig}
	info := ClientInfo{UserID: 1, Username: "alice", VoiceChannelID: 100}

	result := handleVoiceE2EEAnnounceV2(context.Background(), cmd, info, deps)

	if result.Error != nil {
		t.Fatalf("unexpected error: %v", result.Error)
	}
	if result.SetE2EEAnnounce == nil || result.SetE2EEAnnounce.announce.key != validB64Key {
		t.Fatalf("SetE2EEAnnounce = %+v, want key %q", result.SetE2EEAnnounce, validB64Key)
	}
	if result.SetE2EEAnnounce.announce.sig != validB64Sig {
		t.Fatalf("SetE2EEAnnounce sig = %q, want %q", result.SetE2EEAnnounce.announce.sig, validB64Sig)
	}
	// The relayed payload must carry the signature.
	evt := result.SetE2EEAnnounce.relay
	if !strings.Contains(string(evt.Payload()), validB64Sig) {
		t.Errorf("relay payload missing signature: %s", evt.Payload())
	}
}

func TestVoiceE2EEAnnounceV2_NoSignature_Refused(t *testing.T) {
	t.Parallel()
	deps := VoiceDeps{}
	cmd := VoiceE2EEAnnounceCmd{userID: 1, PublicKey: validB64Key}
	info := ClientInfo{UserID: 1, Username: "alice", VoiceChannelID: 100}

	result := handleVoiceE2EEAnnounceV2(context.Background(), cmd, info, deps)

	if result.Error == nil {
		t.Fatal("an announce without a signature must be refused")
	}
	var ce ClientError
	if !errors.As(result.Error, &ce) || ce.Code != ErrCodeBadPayload || ce.Message != "signature is required" {
		t.Errorf("error = %+v, want BAD_PAYLOAD signature is required", result.Error)
	}
	if result.SetE2EEAnnounce != nil {
		t.Errorf("a refused announce stored %+v", result.SetE2EEAnnounce)
	}
	if len(result.Events) != 0 {
		t.Errorf("a refused announce emitted %d events", len(result.Events))
	}
}

func TestVoiceE2EEAnnounceV2_SignatureInvalidBase64(t *testing.T) {
	t.Parallel()
	deps := VoiceDeps{}
	cmd := VoiceE2EEAnnounceCmd{userID: 1, PublicKey: validB64Key, Signature: "!!!not-base64!!!"}
	info := ClientInfo{UserID: 1, VoiceChannelID: 100}

	result := handleVoiceE2EEAnnounceV2(context.Background(), cmd, info, deps)

	requireClientErrorCode(t, result.Error, ErrCodeBadPayload, "expected error for invalid signature base64")
	if result.SetE2EEAnnounce != nil {
		t.Error("invalid signature must not store the public key")
	}
}

func TestVoiceE2EEAnnounceV2_SignatureTooLarge(t *testing.T) {
	t.Parallel()
	deps := VoiceDeps{}
	big := base64.StdEncoding.EncodeToString(make([]byte, 200))
	cmd := VoiceE2EEAnnounceCmd{userID: 1, PublicKey: validB64Key, Signature: big}
	info := ClientInfo{UserID: 1, VoiceChannelID: 100}

	result := handleVoiceE2EEAnnounceV2(context.Background(), cmd, info, deps)

	requireClientErrorCode(t, result.Error, ErrCodeBadPayload, "expected error for oversized signature")
}
