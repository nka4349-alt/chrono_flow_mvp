# frozen_string_literal: true

class UsersController < ApplicationController
  skip_before_action :require_login!, only: %i[new create], raise: false

  def new
    @user = User.new
  end

  def create
    @user = User.new(user_params)

    if @user.save
      detach_push_subscription
      reset_session
      session[:user_id] = @user.id
      redirect_to root_path, notice: 'ユーザーを作成しました'
    else
      render :new, status: :unprocessable_entity
    end
  end

  private

  def user_params
    params.require(:user).permit(:name, :email, :password, :password_confirmation)
  end
end
