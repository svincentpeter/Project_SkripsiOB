import { describe, expect, it } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS } from '../../shared/data/mockData';
import {
  isScreenPermittedForRole,
  getDefaultScreenForUser,
  canUserAccessBackoffice,
  hasPermission
} from '../authNavigationService';
import { UserSession } from '../../shared/types';

const makeUser = (role: UserSession['role']): UserSession => ({
  id: 1,
  name: 'Test',
  email: 'test@omahban.com',
  role,
  branch_name: 'Cabang 3 Magelang',
});

describe('deny by default', () => {
  it('denies screens for roles without a permission config', () => {
    expect(isScreenPermittedForRole('dashboard', 'TAMU', DEFAULT_ROLE_PERMISSIONS)).toBe(false);
    expect(isScreenPermittedForRole('pos', 'TAMU', DEFAULT_ROLE_PERMISSIONS)).toBe(false);
  });

  it('hasPermission: owner gets all, other roles follow config, no user gets none', () => {
    expect(hasPermission(makeUser('OWNER'), DEFAULT_ROLE_PERMISSIONS, 'accounting_hub')).toBe(true);
    expect(hasPermission(makeUser('KASIR'), DEFAULT_ROLE_PERMISSIONS, 'receipt')).toBe(true);
    expect(hasPermission(makeUser('KASIR'), DEFAULT_ROLE_PERMISSIONS, 'goods_receipt')).toBe(false);
    expect(hasPermission(makeUser('GUDANG'), DEFAULT_ROLE_PERMISSIONS, 'stock_opname')).toBe(true);
    expect(hasPermission(null, DEFAULT_ROLE_PERMISSIONS, 'pos')).toBe(false);
  });

  it('default role permissions list every server key, SAK EMKM keys denied', () => {
    expect(DEFAULT_ROLE_PERMISSIONS.KASIR.cash_session).toBe(true);
    expect(DEFAULT_ROLE_PERMISSIONS.KASIR.cash_movement).toBe(false);
    for (const role of ['KASIR', 'GUDANG'] as const) {
      const keys = Object.keys(DEFAULT_ROLE_PERMISSIONS[role]);
      expect(keys).toHaveLength(22);
      expect(keys).toContain('sales_return');
      expect(keys).toContain('purchase_return');
      expect(keys).toContain('accounts_receivable');
      expect(keys).not.toContain('booking_dp');
      expect(keys).not.toContain('bon_receivable');
      expect(DEFAULT_ROLE_PERMISSIONS[role].fixed_assets).toBe(false);
      expect(DEFAULT_ROLE_PERMISSIONS[role].bank_reconciliation).toBe(false);
    }
    expect(DEFAULT_ROLE_PERMISSIONS.KASIR.sales_return).toBe(true);
    expect(DEFAULT_ROLE_PERMISSIONS.KASIR.accounts_receivable).toBe(true);
    expect(DEFAULT_ROLE_PERMISSIONS.GUDANG.purchase_return).toBe(true);
    expect(DEFAULT_ROLE_PERMISSIONS.GUDANG.accounts_receivable).toBe(false);
  });

  it('daily reports screen: kasir sees own recap by default, gudang does not', () => {
    expect(isScreenPermittedForRole('daily_reports', 'KASIR', DEFAULT_ROLE_PERMISSIONS)).toBe(true);
    expect(isScreenPermittedForRole('daily_reports', 'GUDANG', DEFAULT_ROLE_PERMISSIONS)).toBe(false);
    expect(isScreenPermittedForRole('daily_reports', 'OWNER', DEFAULT_ROLE_PERMISSIONS)).toBe(true);
  });

  it('ledger screen opens for fixed asset or bank reconciliation access alone', () => {
    const onlyAssets = { ...DEFAULT_ROLE_PERMISSIONS, GUDANG: { ...DEFAULT_ROLE_PERMISSIONS.GUDANG, fixed_assets: true } };
    const onlyBank = { ...DEFAULT_ROLE_PERMISSIONS, KASIR: { ...DEFAULT_ROLE_PERMISSIONS.KASIR, bank_reconciliation: true } };
    expect(isScreenPermittedForRole('ledger', 'GUDANG', onlyAssets)).toBe(true);
    expect(isScreenPermittedForRole('ledger', 'KASIR', onlyBank)).toBe(true);
  });

  it('default screen follows the configured permissions, not the role name', () => {
    const noPos = {
      ...DEFAULT_ROLE_PERMISSIONS,
      KASIR: { ...DEFAULT_ROLE_PERMISSIONS.KASIR, pos: false },
    };
    expect(getDefaultScreenForUser('KASIR', noPos)).toBe('receipt');
  });
});

describe('authNavigationService', () => {
  describe('isScreenPermittedForRole', () => {
    it('OWNER should have access to all screens', () => {
      expect(isScreenPermittedForRole('dashboard', 'OWNER', DEFAULT_ROLE_PERMISSIONS)).toBe(true);
      expect(isScreenPermittedForRole('pos', 'OWNER', DEFAULT_ROLE_PERMISSIONS)).toBe(true);
      expect(isScreenPermittedForRole('ledger', 'OWNER', DEFAULT_ROLE_PERMISSIONS)).toBe(true);
      expect(isScreenPermittedForRole('settings', 'OWNER', DEFAULT_ROLE_PERMISSIONS)).toBe(true);
      expect(isScreenPermittedForRole('receipt', 'OWNER', DEFAULT_ROLE_PERMISSIONS)).toBe(true);
      expect(isScreenPermittedForRole('owner_approvals', 'OWNER', DEFAULT_ROLE_PERMISSIONS)).toBe(true);
    });

    it('owner_approvals screen is strictly exclusive to OWNER', () => {
      expect(isScreenPermittedForRole('owner_approvals', 'KASIR', DEFAULT_ROLE_PERMISSIONS)).toBe(false);
      expect(isScreenPermittedForRole('owner_approvals', 'GUDANG', DEFAULT_ROLE_PERMISSIONS)).toBe(false);
      const elevatedKasir = {
        ...DEFAULT_ROLE_PERMISSIONS,
        KASIR: { ...DEFAULT_ROLE_PERMISSIONS.KASIR, cash_session_approve: true, dashboard: true },
      };
      expect(isScreenPermittedForRole('owner_approvals', 'KASIR', elevatedKasir)).toBe(false);
    });

    it('KASIR should have access to POS, Receipt, and Pembantu Piutang (ledger), but NOT dashboard/expenses/financials/settings', () => {
      expect(isScreenPermittedForRole('pos', 'KASIR', DEFAULT_ROLE_PERMISSIONS)).toBe(true);
      expect(isScreenPermittedForRole('receipt', 'KASIR', DEFAULT_ROLE_PERMISSIONS)).toBe(true);
      expect(isScreenPermittedForRole('ledger', 'KASIR', DEFAULT_ROLE_PERMISSIONS)).toBe(true);
      expect(isScreenPermittedForRole('dashboard', 'KASIR', DEFAULT_ROLE_PERMISSIONS)).toBe(false);
      expect(isScreenPermittedForRole('expenses', 'KASIR', DEFAULT_ROLE_PERMISSIONS)).toBe(false);
      expect(isScreenPermittedForRole('financials', 'KASIR', DEFAULT_ROLE_PERMISSIONS)).toBe(false);
      expect(isScreenPermittedForRole('settings', 'KASIR', DEFAULT_ROLE_PERMISSIONS)).toBe(false);
    });

    it('a cash approver or cash-movement role reaches the ledger screen (Kas & Bank tab)', () => {
      for (const key of ['cash_session_approve', 'cash_movement'] as const) {
        const perms = { ...DEFAULT_ROLE_PERMISSIONS, KASIR: { ...DEFAULT_ROLE_PERMISSIONS.KASIR, [key]: true } };
        expect(isScreenPermittedForRole('ledger', 'KASIR', perms)).toBe(true);
        expect(canUserAccessBackoffice('KASIR', perms)).toBe(true);
      }
    });

    it('GUDANG should only have access to inventory, but NOT POS or dashboard', () => {
      expect(isScreenPermittedForRole('inventory', 'GUDANG', DEFAULT_ROLE_PERMISSIONS)).toBe(true);
      expect(isScreenPermittedForRole('pos', 'GUDANG', DEFAULT_ROLE_PERMISSIONS)).toBe(false);
      expect(isScreenPermittedForRole('dashboard', 'GUDANG', DEFAULT_ROLE_PERMISSIONS)).toBe(false);
      expect(isScreenPermittedForRole('ledger', 'GUDANG', DEFAULT_ROLE_PERMISSIONS)).toBe(false);
    });
  });

  describe('getDefaultScreenForUser', () => {
    it('returns pos for KASIR', () => {
      expect(getDefaultScreenForUser('KASIR', DEFAULT_ROLE_PERMISSIONS)).toBe('pos');
    });

    it('returns inventory for GUDANG', () => {
      expect(getDefaultScreenForUser('GUDANG', DEFAULT_ROLE_PERMISSIONS)).toBe('inventory');
    });

    it('returns dashboard for OWNER', () => {
      expect(getDefaultScreenForUser('OWNER', DEFAULT_ROLE_PERMISSIONS)).toBe('dashboard');
    });
  });

  describe('canUserAccessBackoffice', () => {
    it('returns true for OWNER', () => {
      expect(canUserAccessBackoffice('OWNER', DEFAULT_ROLE_PERMISSIONS)).toBe(true);
    });

    it('returns false for KASIR who only has POS access (without accounts_receivable)', () => {
      const posOnly = {
        ...DEFAULT_ROLE_PERMISSIONS,
        KASIR: { ...DEFAULT_ROLE_PERMISSIONS.KASIR, accounts_receivable: false },
      };
      expect(canUserAccessBackoffice('KASIR', posOnly)).toBe(false);
    });
  });
});
