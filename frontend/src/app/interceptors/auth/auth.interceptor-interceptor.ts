import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject, PLATFORM_ID } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { Router } from '@angular/router';
import { catchError, throwError } from 'rxjs';

export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const platformId = inject(PLATFORM_ID);
  const router = inject(Router);
  const isBrowser = isPlatformBrowser(platformId);

  let requestToSend = req;

  if (isBrowser) {
    const token = localStorage.getItem('auth_token');

    if (token) {
      requestToSend = req.clone({
        setHeaders: {
          Authorization: `Bearer ${token}`
        }
      });
    }
  }

  return next(requestToSend).pipe(
    catchError((error: HttpErrorResponse) => {
      const isAuthEndpoint = req.url.includes('/users/login') || req.url.includes('/users/create');

      if (isBrowser && error.status === 401 && !isAuthEndpoint) {
        localStorage.removeItem('auth_token');
        localStorage.removeItem('chats_cache');
        router.navigate(['/login']);
      }

      return throwError(() => error);
    })
  );
};