/** Nhãn hiển thị riêng của nhóm G2. */
export const AGE_BUCKET_LABELS_VI: Record<string, string> = {
  '0-6h': 'dưới 6 giờ',
  '6-24h': '6 đến 24 giờ',
  '1-3d': '1 đến 3 ngày',
  '3-7d': '3 đến 7 ngày',
  '7-30d': '7 đến 30 ngày',
  '30d+': 'trên 30 ngày',
};

export const CONFIDENCE: Record<string, string> = {
  high: 'Nhiều mốc quan sát, đủ video nền',
  medium: 'Đủ dữ liệu tối thiểu để tính',
  low: 'Thiếu dữ liệu, cần đánh giá thủ công',
};
