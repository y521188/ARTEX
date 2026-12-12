package localstore

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
)

// secretKeySize is AES-256.
const secretKeySize = 32

// loadOrCreateSecretKey reads root/secret.key, creating it with random bytes on
// first use. Losing this file makes the encrypted API keys unreadable; the
// agent then needs the key re-entered (the database itself is not encrypted).
func loadOrCreateSecretKey(root string) ([]byte, error) {
	path := filepath.Join(root, "secret.key")
	b, err := os.ReadFile(path)
	switch {
	case err == nil:
		if len(b) != secretKeySize {
			return nil, fmt.Errorf("secret key %s is %d bytes, want %d; delete it to reset local secrets", path, len(b), secretKeySize)
		}
		return b, nil
	case errors.Is(err, os.ErrNotExist):
		key := make([]byte, secretKeySize)
		if _, err := io.ReadFull(rand.Reader, key); err != nil {
			return nil, fmt.Errorf("generate secret key: %w", err)
		}
		if err := replaceFile(path, key); err != nil {
			return nil, fmt.Errorf("write %s: %w", path, err)
		}
		return key, nil
	default:
		return nil, fmt.Errorf("read %s: %w", path, err)
	}
}

// replaceFile writes data to path atomically: a crash leaves either the old
// file or the complete new one, never a truncated secret key.
func replaceFile(path string, data []byte) error {
	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, ".artex-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName)
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Chmod(tmpName, 0o600); err != nil {
		return err
	}
	return os.Rename(tmpName, path)
}

// seal returns nonce||AES-256-GCM ciphertext.
func seal(key []byte, plaintext string) ([]byte, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return nil, err
	}
	return gcm.Seal(nonce, nonce, []byte(plaintext), nil), nil
}

// openSealed reverses seal.
func openSealed(key, sealed []byte) (string, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	if len(sealed) < gcm.NonceSize() {
		return "", errors.New("ciphertext is truncated")
	}
	nonce, body := sealed[:gcm.NonceSize()], sealed[gcm.NonceSize():]
	plaintext, err := gcm.Open(nil, nonce, body, nil)
	if err != nil {
		return "", errors.New("ciphertext does not match this secret.key")
	}
	return string(plaintext), nil
}
