package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/Autumn-27/artex/localstore"
)

// localChatConfig is the resolved model connection for one chat request.
type localChatConfig struct {
	Provider string
	Model    string
	BaseURL  string
	APIKey   string
}

type localChatMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type localChatRequest struct {
	ConversationID int64  `json:"conversation_id"`
	Message        string `json:"message"`
}

func loadLocalChatConfig(ctx context.Context, st *localstore.Store) (localChatConfig, error) {
	saved, err := st.LoadModelConfig(ctx)
	if err != nil {
		return localChatConfig{}, err
	}
	if saved.Provider == "" || saved.Model == "" {
		return localChatConfig{}, errors.New("no model is connected yet")
	}
	if saved.APIKey == "" {
		return localChatConfig{}, errors.New("no API key is stored")
	}
	return localChatConfig(saved), nil
}

func (c localChatConfig) endpoint() (string, error) {
	switch c.Provider {
	case "openai":
		return "https://api.openai.com/v1/chat/completions", nil
	case "deepseek":
		return "https://api.deepseek.com/chat/completions", nil
	case "anthropic":
		return "https://api.anthropic.com/v1/messages", nil
	case "compatible":
		base := strings.TrimRight(c.BaseURL, "/")
		if base == "" {
			return "", errors.New("compatible provider has no base_url")
		}
		return base + "/chat/completions", nil
	default:
		return "", fmt.Errorf("unknown provider %q", c.Provider)
	}
}

const localSystemPrompt = `You are ARTEX, a local AI agent running on the user's own computer.
You are in a single-user desktop app: there is no login and no remote server.
Answer concisely and practically. If the user asks you to inspect or change this
machine, explain what you would do first; tool execution is not enabled yet.`

// streamLocalChat calls the configured provider and forwards text deltas.
func streamLocalChat(ctx context.Context, cfg localChatConfig, history []localChatMessage, onDelta func(string) error) error {
	endpoint, err := cfg.endpoint()
	if err != nil {
		return err
	}
	if cfg.Provider == "anthropic" {
		return streamAnthropic(ctx, cfg, endpoint, history, onDelta)
	}
	return streamOpenAICompatible(ctx, cfg, endpoint, history, onDelta)
}

func streamOpenAICompatible(ctx context.Context, cfg localChatConfig, endpoint string, history []localChatMessage, onDelta func(string) error) error {
	payload := map[string]any{
		"model":    cfg.Model,
		"stream":   true,
		"messages": append([]localChatMessage{{Role: "system", Content: localSystemPrompt}}, history...),
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+cfg.APIKey)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return fmt.Errorf("connect to %s: %w", cfg.Provider, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return providerError(resp)
	}
	return parseOpenAISSE(resp.Body, onDelta)
}

func streamAnthropic(ctx context.Context, cfg localChatConfig, endpoint string, history []localChatMessage, onDelta func(string) error) error {
	payload := map[string]any{
		"model":      cfg.Model,
		"max_tokens": 4096,
		"system":     localSystemPrompt,
		"stream":     true,
		"messages":   history,
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("x-api-key", cfg.APIKey)
	req.Header.Set("anthropic-version", "2023-06-01")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return fmt.Errorf("connect to anthropic: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return providerError(resp)
	}
	return parseAnthropicSSE(resp.Body, onDelta)
}

func providerError(resp *http.Response) error {
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 16<<10))
	msg := strings.TrimSpace(string(body))
	if msg == "" {
		msg = resp.Status
	}
	return fmt.Errorf("model provider returned HTTP %d: %s", resp.StatusCode, msg)
}

func parseOpenAISSE(r io.Reader, onDelta func(string) error) error {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64<<10), 1<<20)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "" {
			continue
		}
		if data == "[DONE]" {
			return nil
		}
		var chunk struct {
			Choices []struct {
				Delta struct {
					Content string `json:"content"`
				} `json:"delta"`
			} `json:"choices"`
		}
		if err := json.Unmarshal([]byte(data), &chunk); err != nil {
			continue
		}
		for _, choice := range chunk.Choices {
			if choice.Delta.Content != "" {
				if err := onDelta(choice.Delta.Content); err != nil {
					return err
				}
			}
		}
	}
	if err := sc.Err(); err != nil && !errors.Is(err, context.Canceled) {
		return fmt.Errorf("read model stream: %w", err)
	}
	return nil
}

func parseAnthropicSSE(r io.Reader, onDelta func(string) error) error {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64<<10), 1<<20)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "" {
			continue
		}
		var event struct {
			Type  string `json:"type"`
			Delta struct {
				Text string `json:"text"`
			} `json:"delta"`
		}
		if err := json.Unmarshal([]byte(data), &event); err != nil {
			continue
		}
		if event.Type == "content_block_delta" && event.Delta.Text != "" {
			if err := onDelta(event.Delta.Text); err != nil {
				return err
			}
		}
	}
	if err := sc.Err(); err != nil && !errors.Is(err, context.Canceled) {
		return fmt.Errorf("read model stream: %w", err)
	}
	return nil
}

// localChatHandler streams one assistant turn as Server-Sent Events.
func localChatHandler(st *localstore.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		cfg, err := loadLocalChatConfig(r.Context(), st)
		if err != nil {
			writeLocalError(w, http.StatusBadRequest, err)
			return
		}
		var req localChatRequest
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&req); err != nil {
			writeLocalError(w, http.StatusBadRequest, fmt.Errorf("invalid request body: %w", err))
			return
		}
		req.Message = strings.TrimSpace(req.Message)
		if req.Message == "" {
			writeLocalError(w, http.StatusBadRequest, errors.New("message is empty"))
			return
		}
		conversationID := req.ConversationID
		if conversationID == 0 {
			title := req.Message
			if len([]rune(title)) > 60 {
				title = string([]rune(title)[:60])
			}
			c, err := st.CreateConversation(r.Context(), title, "local")
			if err != nil {
				writeLocalError(w, http.StatusInternalServerError, err)
				return
			}
			conversationID = c.ID
		} else if _, err := st.GetConversation(r.Context(), conversationID); err != nil {
			writeLocalError(w, http.StatusNotFound, err)
			return
		}
		if _, err := st.AppendMessage(r.Context(), conversationID, "user", req.Message); err != nil {
			writeLocalError(w, http.StatusInternalServerError, err)
			return
		}
		history, err := st.ListMessages(r.Context(), conversationID, 40)
		if err != nil {
			writeLocalError(w, http.StatusInternalServerError, err)
			return
		}
		msgs := make([]localChatMessage, 0, len(history))
		for _, m := range history {
			if m.Role != "user" && m.Role != "assistant" {
				continue
			}
			msgs = append(msgs, localChatMessage{Role: m.Role, Content: m.Content})
		}

		flusher, ok := w.(http.Flusher)
		if !ok {
			writeLocalError(w, http.StatusInternalServerError, errors.New("streaming unsupported"))
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Connection", "keep-alive")
		w.Header().Set("X-Accel-Buffering", "no")
		w.WriteHeader(http.StatusOK)
		if err := writeLocalEvent(w, flusher, "start", map[string]any{
			"conversation_id": conversationID,
			"provider":        cfg.Provider,
			"model":           cfg.Model,
		}); err != nil {
			return
		}

		var answer strings.Builder
		err = streamLocalChat(r.Context(), cfg, msgs, func(delta string) error {
			answer.WriteString(delta)
			return writeLocalEvent(w, flusher, "delta", map[string]string{"text": delta})
		})
		if err != nil {
			_ = writeLocalEvent(w, flusher, "error", map[string]string{"error": err.Error()})
			return
		}
		// The request context may already be canceled if the browser closed the
		// stream; persist what the model produced with a fresh short context.
		saveCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		msg, err := st.AppendMessage(saveCtx, conversationID, "assistant", answer.String())
		if err != nil {
			_ = writeLocalEvent(w, flusher, "error", map[string]string{"error": "could not save the reply: " + err.Error()})
			return
		}
		_ = writeLocalEvent(w, flusher, "done", map[string]any{
			"conversation_id": conversationID,
			"message_id":      msg.ID,
			"content":         answer.String(),
		})
	}
}

func writeLocalEvent(w io.Writer, flusher http.Flusher, event string, payload any) error {
	data, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	if _, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, data); err != nil {
		return err
	}
	flusher.Flush()
	return nil
}

// localConversationsHandler serves the conversation list for the local UI.
func localConversationsHandler(st *localstore.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		list, err := st.ListConversations(r.Context(), 100)
		if err != nil {
			writeLocalError(w, http.StatusInternalServerError, err)
			return
		}
		writeLocalJSON(w, http.StatusOK, list)
	}
}

func parseInt64(v string) (int64, error) {
	n, err := strconv.ParseInt(v, 10, 64)
	if err != nil || n <= 0 {
		return 0, errors.New("invalid id")
	}
	return n, nil
}

// localMessagesHandler serves one conversation's history.
func localMessagesHandler(st *localstore.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, err := parseInt64(r.PathValue("id"))
		if err != nil {
			writeLocalError(w, http.StatusBadRequest, errors.New("invalid conversation id"))
			return
		}
		list, err := st.ListMessages(r.Context(), id, 500)
		if err != nil {
			writeLocalError(w, http.StatusInternalServerError, err)
			return
		}
		writeLocalJSON(w, http.StatusOK, list)
	}
}
