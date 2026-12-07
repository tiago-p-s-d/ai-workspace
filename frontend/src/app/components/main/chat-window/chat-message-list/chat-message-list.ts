import { Component, ElementRef, ViewChild, input } from '@angular/core';
import { Message } from '../../../../services/chat/window/chat-window';
import { MarkdownPipe } from '../../../../pipes/markdown.pipe';

export interface MessageAttachmentView {
  name: string;
  type: string;
  meta: string;
  body: string;
}

@Component({
  selector: 'app-chat-message-list',
  standalone: true,
  imports: [MarkdownPipe],
  templateUrl: './chat-message-list.html',
  styleUrl: './chat-message-list.css'
})
export class ChatMessageList {
  @ViewChild('scrollContainer') private scrollContainer!: ElementRef<HTMLDivElement>;

  messages = input.required<Message[]>();
  isLoadingMessages = input.required<boolean>();
  isSending = input.required<boolean>();

  scrollToBottom(): void {
    try {
      if (this.scrollContainer) {
        this.scrollContainer.nativeElement.scrollTop =
          this.scrollContainer.nativeElement.scrollHeight;
      }
    } catch (err) {
      console.error('Auto-scroll failed:', err);
    }
  }

  /**
   * Extracts closed or still-open <think> blocks during live streaming.
   */
  extractThinking(content: string): string | null {
    const closedMatch = content.match(/<think>([\s\S]*?)<\/think>/i);
    if (closedMatch) {
      return closedMatch[1].trim() || null;
    }

    const openMatch = content.match(/<think>([\s\S]*)$/i);
    if (openMatch) {
      return openMatch[1].trim() || 'Thinking...';
    }

    return null;
  }

  isThinkingInProgress(content: string): boolean {
    return /<think>/i.test(content) && !/<\/think>/i.test(content);
  }

  cleanContent(content: string): string {
    const withoutClosed = content.replace(/<think>[\s\S]*?<\/think>/gi, '');
    return withoutClosed.replace(/<think>[\s\S]*$/gi, '').trim();
  }

  extractAttachments(content: string): MessageAttachmentView[] {
    const results: MessageAttachmentView[] = [];
    const regex = /<attachment\s+([^>]*)>([\s\S]*?)<\/attachment>/gi;
    let match: RegExpExecArray | null;

    while ((match = regex.exec(content)) !== null) {
      const attrs = match[1] || '';
      const body = (match[2] || '').trim();
      const name = attrs.match(/name="([^"]+)"/i)?.[1] || 'document';
      const type = attrs.match(/type="([^"]+)"/i)?.[1] || 'text';
      const meta = attrs.match(/meta="([^"]+)"/i)?.[1] || '';
      results.push({ name, type, meta, body });
    }

    return results;
  }

  stripAttachments(content: string): string {
    return content.replace(/<attachment\s+[^>]*>[\s\S]*?<\/attachment>/gi, '').trim();
  }

  onMessagesClick(event: MouseEvent): void {
    const target = event.target as HTMLElement | null;
    if (!target) return;

    const copyBtn = target.closest('.md-copy-btn') as HTMLButtonElement | null;
    if (!copyBtn) return;

    const encoded = copyBtn.getAttribute('data-code') || '';
    try {
      const binary = atob(encoded);
      const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
      const decoded = new TextDecoder('utf-8').decode(bytes);
      navigator.clipboard.writeText(decoded);
      const originalLabel = copyBtn.textContent;
      copyBtn.textContent = 'Copied!';
      setTimeout(() => {
        copyBtn.textContent = originalLabel || 'Copy';
      }, 1500);
    } catch (err) {
      console.error('Copy code failed:', err);
    }
  }
}
