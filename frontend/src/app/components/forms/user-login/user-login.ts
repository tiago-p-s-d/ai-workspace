import { Component, inject, signal } from '@angular/core';
import { FormBuilder, Validators, ReactiveFormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { UserService } from '../../../services/user/user.service';
import { ChatLayoutService } from '../../../services/chat/layout/chat-layout';
import { MemoryService } from '../../../services/memory/memory.service';

@Component({
  selector: 'app-user-login',
  imports: [ReactiveFormsModule, RouterLink],
  templateUrl: './user-login.html',
  styleUrl: './user-login.css',
})
export class UserLogin {
  private fb = inject(FormBuilder);
  private userService = inject(UserService);
  private chatLayoutService = inject(ChatLayoutService);
  private memoryService = inject(MemoryService);
  private router = inject(Router);

  errorMessage = signal<string | null>(null);
  isSubmitting = signal<boolean>(false);

  loginForm = this.fb.group({
    email: ['', [Validators.required, Validators.email]],
    password: ['', Validators.required]
  });

  /**
   * Handles user authentication form submission.
   * Resets previous cached state and redirects to the chatbot interface upon successful login.
   */
  onLogin(): void {
    if (this.loginForm.invalid || this.isSubmitting()) {
      return;
    }

    this.errorMessage.set(null);
    this.isSubmitting.set(true);

    this.userService.login(this.loginForm.value).subscribe({
      next: () => {
        this.chatLayoutService.clearState();
        this.memoryService.clearState();
        this.isSubmitting.set(false);
        this.router.navigate(['/chat']);
      },
      error: (err) => {
        this.isSubmitting.set(false);
        const msg = err.error?.error || 'Invalid email or password.';
        this.errorMessage.set(msg);
      }
    });
  }
}