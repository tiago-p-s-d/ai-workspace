import { Component, OnInit, inject, PLATFORM_ID, signal } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { Router, RouterOutlet, RouterLink, RouterLinkActive } from '@angular/router';
import { ChatLayoutService } from '../../../services/chat/layout/chat-layout';
import { UserService } from '../../../services/user/user.service';
import { MemoryService } from '../../../services/memory/memory.service';
import { MemoryDrawer } from '../memory-drawer/memory-drawer';

@Component({
  selector: 'app-chat-layout',
  standalone: true,
  imports: [RouterOutlet, RouterLink, RouterLinkActive, MemoryDrawer],
  templateUrl: './chat-layout.html',
  styleUrl: './chat-layout.css'
})
export class ChatLayout implements OnInit {
  private platformId = inject(PLATFORM_ID);
  protected layoutService = inject(ChatLayoutService);
  protected memoryService = inject(MemoryService);
  private userService = inject(UserService);
  private router = inject(Router);

  chats = this.layoutService.chats;
  isLoading = this.layoutService.isLoading;
  isMobileSidebarOpen = signal<boolean>(false);
  userEmail: string | null = null;

  ngOnInit(): void {
    // Executa apenas no navegador para evitar erro 401 e recusa de conexão no SSR
    if (isPlatformBrowser(this.platformId)) {
      this.userEmail = this.userService.getUserEmail();
      this.fetchHistory();
      this.memoryService.loadMemories().subscribe({ error: () => {} });
    }
  }

  fetchHistory(): void {
    this.layoutService.loadUserChats().subscribe({
      error: (err) => console.error('Failed to load chat history:', err)
    });
  }

  toggleMobileSidebar(): void {
    this.isMobileSidebarOpen.update((v) => !v);
  }

  closeMobileSidebar(): void {
    this.isMobileSidebarOpen.set(false);
  }

  handleNewChat(): void {
    this.closeMobileSidebar();
    this.layoutService.createNewChat().subscribe();
  }

  handleLogout(): void {
    this.userService.logout();
    this.layoutService.clearState();
    this.memoryService.clearState();
    this.router.navigate(['/login']);
  }

  onDeleteChat(event: MouseEvent, chatId: string): void {
    event.stopPropagation();
    event.preventDefault();

    if (confirm('Are you sure you want to delete this conversation?')) {
      this.layoutService.deleteChat(chatId).subscribe({
        next: () => {
          if (this.router.url.includes(chatId)) {
            this.router.navigate(['/chat']);
          }
        },
        error: (err) => {
          console.error('Failed to delete chat:', err);
        }
      });
    }
  }
}