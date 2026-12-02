import { Injectable, OnModuleInit, UnauthorizedException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { User } from './schemas/user.schema';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcryptjs';

@Injectable()
export class AuthService implements OnModuleInit {
  constructor(
    @InjectModel(User.name) private userModel: Model<User>,
    private jwtService: JwtService,
    private configService: ConfigService,
  ) { }

  async onModuleInit() {
    await this.seedAdminUser();
  }

  async seedAdminUser() {
    const rawEmail = this.configService.get<string>('ADMIN_EMAIL');
    const adminPassword = this.configService.get<string>('ADMIN_PASSWORD');

    if (!rawEmail || !adminPassword) {
      console.warn('[AuthService] ADMIN_EMAIL or ADMIN_PASSWORD not set in .env; skipping admin sync.');
      return;
    }

    const adminEmail = rawEmail.trim().toLowerCase();

    await this.userModel.deleteMany({ role: 'admin', email: { $ne: adminEmail } });

    const existingAdmin = await this.userModel.findOne({ email: adminEmail });
    if (!existingAdmin) {
      const passwordHash = await bcrypt.hash(adminPassword, 10);
      const newAdmin = new this.userModel({
        email: adminEmail,
        passwordHash,
        role: 'admin',
      });
      await newAdmin.save();
      console.log(`[AuthService] Seeded default admin user: ${adminEmail}`);
    } else {
      const passwordMatches = await bcrypt.compare(adminPassword, existingAdmin.passwordHash);
      if (!passwordMatches) {
        existingAdmin.passwordHash = await bcrypt.hash(adminPassword, 10);
        await existingAdmin.save();
        console.log(`[AuthService] Updated admin password for: ${adminEmail}`);
      } else {
        console.log(`[AuthService] Admin user already exists: ${adminEmail}`);
      }
    }
  }

  async login(loginDto: any) {
    const { email, password } = loginDto;
    const user = await this.userModel.findOne({ email: String(email || '').trim().toLowerCase() });

    if (!user) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const isPasswordValid = await bcrypt.compare(password, user.passwordHash);
    if (!isPasswordValid) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const payload = { sub: user._id, email: user.email, role: user.role };
    return {
      access_token: this.jwtService.sign(payload),
      user: {
        id: user._id,
        email: user.email,
        role: user.role,
      },
    };
  }
}
