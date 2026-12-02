package localstore

import "context"

// ModelConfig is a snapshot of the local model connection.
type ModelConfig struct {
	Provider string
	Model    string
	BaseURL  string
	APIKey   string
}

// LoadModelConfig reads all fields from the same SQLite snapshot.
func (s *Store) LoadModelConfig(ctx context.Context) (ModelConfig, error) {
	var cfg ModelConfig
	var key []byte
	err := s.db.QueryRowContext(ctx, `
		SELECT COALESCE((SELECT value FROM settings WHERE key='llm.provider'), ''),
		       COALESCE((SELECT value FROM settings WHERE key='llm.model'), ''),
		       COALESCE((SELECT value FROM settings WHERE key='llm.base_url'), ''),
		       (SELECT ciphertext FROM secrets WHERE name='llm.api_key')
	`).Scan(&cfg.Provider, &cfg.Model, &cfg.BaseURL, &key)
	if err != nil || key == nil {
		return cfg, err
	}
	cfg.APIKey, err = openSealed(s.secretKey, key)
	return cfg, err
}

// SaveModelConfig updates the connection in one transaction. An empty API key
// preserves the saved key.
func (s *Store) SaveModelConfig(ctx context.Context, cfg ModelConfig) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	ts := now()
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO settings(key, value, updated_at)
		VALUES ('llm.provider', ?, ?), ('llm.model', ?, ?), ('llm.base_url', ?, ?)
		ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at
	`, cfg.Provider, ts, cfg.Model, ts, cfg.BaseURL, ts); err != nil {
		return err
	}
	if cfg.APIKey != "" {
		key, err := seal(s.secretKey, cfg.APIKey)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO secrets(name, ciphertext, updated_at) VALUES('llm.api_key', ?, ?)
			ON CONFLICT(name) DO UPDATE SET ciphertext=excluded.ciphertext, updated_at=excluded.updated_at
		`, key, ts); err != nil {
			return err
		}
	}
	return tx.Commit()
}
