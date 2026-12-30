import { Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  // Declaring a zero-argument constructor prevents Nest 12 from reflecting
  // the mixin's optional AuthModuleOptions parameter as a required dependency.
  constructor() {
    super();
  }
}
