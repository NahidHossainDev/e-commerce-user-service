/**
 * Refund Constants and Configuration
 *
 * This file contains all constants, configuration values, and business rules
 * related to the refund system.
 */

// ============================================================================
// Refund Eligibility Rules
// ============================================================================

/**
 * Number of days within which refund can be requested after delivery
 */
export const REFUND_WINDOW_DAYS = {
  STANDARD: 30, // Standard products
  ELECTRONICS: 14, // Electronics and gadgets
  PERISHABLE: 7, // Perishable items
  CUSTOM: 0, // Custom/personalized items (non-refundable)
  DIGITAL: 0, // Digital products (non-refundable after download)
};

/**
 * Order statuses that are eligible for refund
 */
export const REFUNDABLE_ORDER_STATUSES = [
  'DELIVERED',
  'SHIPPED', // Can request refund even before delivery
];

/**
 * Reasons that require evidence
 */
export const EVIDENCE_REQUIRED_REASONS = [
  'DAMAGED_PRODUCT',
  'WRONG_ITEM',
  'DEFECTIVE_PRODUCT',
  'NOT_AS_DESCRIBED',
  'QUALITY_ISSUE',
];

/**
 * Maximum number of refunds per user per month before flagging
 */
export const MAX_REFUNDS_PER_USER_PER_MONTH = 5;

/**
 * Maximum refund amount per user per month before flagging
 */
export const MAX_REFUND_AMOUNT_PER_USER_PER_MONTH = 5000;

// ============================================================================
// Stock Restoration Rules
// ============================================================================

/**
 * Reasons where stock should be restored to sellable inventory
 */
export const RESTORE_TO_SELLABLE_INVENTORY = [
  'CUSTOMER_CHANGED_MIND',
  'SIZE_FIT_ISSUE',
  'DUPLICATE_ORDER',
];

/**
 * Reasons where stock should be marked as damaged
 */
export const RESTORE_TO_DAMAGED_INVENTORY = [
  'DAMAGED_PRODUCT',
  'DEFECTIVE_PRODUCT',
  'QUALITY_ISSUE',
];

// ============================================================================
// Notification Templates
// ============================================================================

export const REFUND_NOTIFICATION_EVENTS = {
  REFUND_REQUESTED: 'refund.requested',
  REFUND_APPROVED: 'refund.approved',
  REFUND_REJECTED: 'refund.rejected',
  REFUND_PROCESSING: 'refund.processing',
  REFUND_COMPLETED: 'refund.completed',
  REFUND_FAILED: 'refund.failed',
  REFUND_CANCELLED: 'refund.cancelled',
  ADMIN_REVIEW_REQUIRED: 'refund.admin_review_required',
  ADMIN_ESCALATION: 'refund.admin_escalation',
};

// ============================================================================
// Refund Status Transitions
// ============================================================================

/**
 * Valid status transitions
 * Key: Current Status, Value: Array of allowed next statuses
 */
export const VALID_STATUS_TRANSITIONS = {
  REQUESTED: ['PENDING_APPROVAL', 'CANCELLED'],
  PENDING_APPROVAL: ['APPROVED', 'REJECTED', 'CANCELLED'],
  APPROVED: ['PROCESSING', 'CANCELLED'],
  PROCESSING: ['COMPLETED', 'FAILED'],
  REJECTED: [], // Terminal state
  COMPLETED: [], // Terminal state
  FAILED: ['PROCESSING'], // Can retry
  CANCELLED: [], // Terminal state
};

/**
 * Check if status transition is valid
 */
export const isValidStatusTransition = (
  currentStatus: string,
  newStatus: string,
): boolean => {
  const allowedTransitions = VALID_STATUS_TRANSITIONS[currentStatus] || [];
  return allowedTransitions.includes(newStatus);
};

// ============================================================================
// Error Messages
// ============================================================================

export const REFUND_ERROR_MESSAGES = {
  ORDER_NOT_FOUND: 'Order not found',
  ORDER_NOT_ELIGIBLE: 'Order is not eligible for refund',
  REFUND_WINDOW_EXPIRED: 'Refund window has expired',
  REFUND_ALREADY_EXISTS: 'A refund request already exists for this order',
  INVALID_REFUND_ITEMS: 'Invalid items specified for refund',
  INVALID_STATUS_TRANSITION: 'Invalid status transition',
  INSUFFICIENT_EVIDENCE: 'Evidence is required for this refund reason',
  AMOUNT_EXCEEDS_ORDER: 'Refund amount exceeds order total',
  PAYMENT_GATEWAY_ERROR: 'Payment gateway error occurred',
  UNAUTHORIZED_ACCESS: 'You are not authorized to access this refund',
  REFUND_NOT_FOUND: 'Refund not found',
  INVALID_REFUND_METHOD: 'Invalid refund method',
  PROCESSING_FEE_INVALID: 'Processing fee cannot exceed refund amount',
};
